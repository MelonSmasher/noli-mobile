import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandOutcomeUnknown } from "@noli/client-runtime/state/runtime";
import type { EnvironmentId, RoutingPolicy } from "@noli/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import {
  makeRoutingWriteQueue,
  routingPolicyKey,
  type RoutingSendOutcome,
} from "./routing-policy-queue";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** How long a write waits for its reply, then for the machine to show it. */
const REPLY_WAIT_MS = 30_000;
const SHOWN_WAIT_MS = 10_000;

/** Routing policy writes queued or in flight, per machine. */
const routingWritesAtom = Atom.make<ReadonlyMap<EnvironmentId, number>>(
  new Map<EnvironmentId, number>(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:routing-policy-writes"));

const shownPolicy = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings.accountRouting;

/** True once the machine shows the policy with this key; false after `SHOWN_WAIT_MS`. */
const machineShows = (environmentId: EnvironmentId, key: string) =>
  new Promise<boolean>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let done = false;
    const finish = (shown: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(shown);
    };
    const check = () => {
      const policy = shownPolicy(environmentId);
      if (policy !== undefined && routingPolicyKey(policy) === key) finish(true);
    };
    const timer = setTimeout(() => finish(false), SHOWN_WAIT_MS);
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
      shows: (key) => machineShows(environmentId, key),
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
 * change never undoes the one before it (`makeRoutingWriteQueue`). One dropped because an
 * earlier one was not confirmed is said to be.
 */
export function useRoutingPolicyWriter(environmentId: EnvironmentId): {
  readonly saving: boolean;
  /** False, with nothing written, while the machine's policy has not loaded. */
  readonly write: (change: (current: RoutingPolicy) => RoutingPolicy) => boolean;
} {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "routing policy update",
    reportFailure: true,
  });
  const saving = (useAtomValue(routingWritesAtom).get(environmentId) ?? 0) > 0;
  const send = async (accountRouting: RoutingPolicy): Promise<RoutingSendOutcome> => {
    // A reply that never comes does not hold every later write; a write not sent by then never is.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REPLY_WAIT_MS);
    const result = await updateSettings(
      { environmentId, input: { patch: { accountRouting } } },
      { signal: abort.signal },
    );
    clearTimeout(timer);
    if (result._tag !== "Failure") return "taken";
    // Cut off, or the connection lost before a reply: the machine may have taken it.
    return abort.signal.aborted || isAtomCommandOutcomeUnknown(result) ? "unknown" : "refused";
  };
  const dropped = () =>
    Dialog.alert(
      gt`Could not save settings`,
      gt`This machine has not confirmed an earlier routing change, so this one was not sent. Check the routing settings and try again.`,
    );
  const write = (change: (current: RoutingPolicy) => RoutingPolicy) =>
    queueFor(environmentId).enqueue({ change, send, dropped });
  return { saving, write };
}
