import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RoutingPolicy } from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";
import { makeRoutingWriteQueue, routingPolicyKey } from "./routing-policy-queue";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** How long a write waits for its reply, then for the machine to show it, before the next. */
const REPLY_WAIT_MS = 30_000;
const SHOWN_WAIT_MS = 5_000;

/** Routing policy writes queued or in flight, per machine. */
const routingWritesAtom = Atom.make<ReadonlyMap<EnvironmentId, number>>(
  new Map<EnvironmentId, number>(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:routing-policy-writes"));

const shownPolicy = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings.accountRouting;

/** Resolves once the machine's policy is no longer `before`, or after `SHOWN_WAIT_MS`. */
const machineShows = (environmentId: EnvironmentId, before: string) =>
  new Promise<void>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const check = () => {
      const policy = shownPolicy(environmentId);
      if (policy !== undefined && routingPolicyKey(policy) !== before) finish();
    };
    const timer = setTimeout(finish, SHOWN_WAIT_MS);
    unsubscribe = appAtomRegistry.subscribe(
      serverEnvironment.configValueAtom(environmentId),
      check,
    );
    if (done) unsubscribe();
    check();
  });

const queues = new Map<EnvironmentId, ReturnType<typeof makeRoutingWriteQueue>>();
const queueFor = (environmentId: EnvironmentId) => {
  let queue = queues.get(environmentId);
  if (queue === undefined) {
    queue = makeRoutingWriteQueue({
      read: () => shownPolicy(environmentId),
      shows: (before) => machineShows(environmentId, before),
      onPending: (count) => {
        const next = new Map(appAtomRegistry.get(routingWritesAtom));
        if (count > 0) next.set(environmentId, count);
        else next.delete(environmentId);
        appAtomRegistry.set(routingWritesAtom, next);
      },
    });
    queues.set(environmentId, queue);
  }
  return queue;
};

/**
 * Writes a machine's routing policy as a change to the latest one, one write at a time, so a
 * change never undoes the one before it (`makeRoutingWriteQueue`).
 */
export function useRoutingPolicyWriter(environmentId: EnvironmentId): {
  readonly saving: boolean;
  /** False, with nothing written, while the machine's policy has not loaded. */
  readonly write: (change: (current: RoutingPolicy) => RoutingPolicy) => boolean;
} {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "routing policy update",
    reportFailure: true,
  });
  const saving = (useAtomValue(routingWritesAtom).get(environmentId) ?? 0) > 0;
  const send = (accountRouting: RoutingPolicy) =>
    Promise.race([
      updateSettings({ environmentId, input: { patch: { accountRouting } } }).then(
        (result) => result._tag !== "Failure",
      ),
      // A reply that never comes does not hold every later write.
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), REPLY_WAIT_MS)),
    ]);
  const write = (change: (current: RoutingPolicy) => RoutingPolicy) =>
    queueFor(environmentId).enqueue({ change, send });
  return { saving, write };
}
