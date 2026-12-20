import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
} from "@noli/client-runtime/state/runtime";
import type { EnvironmentId, RoutingPolicy } from "@noli/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { makeRoutingWriteQueue, type RoutingSendOutcome } from "./routing-policy-queue";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** How long a write waits for its reply before the next goes on. */
const REPLY_WAIT_MS = 30_000;

/** Routing policy writes queued or in flight, per machine. */
const routingWritesAtom = Atom.make<ReadonlyMap<EnvironmentId, number>>(
  new Map<EnvironmentId, number>(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:routing-policy-writes"));

const shownPolicy = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings.accountRouting;

const queues = new Map<EnvironmentId, ReturnType<typeof makeRoutingWriteQueue>>();
const queueFor = (environmentId: EnvironmentId) => {
  let queue = queues.get(environmentId);
  if (queue === undefined) {
    queue = makeRoutingWriteQueue({
      read: () => shownPolicy(environmentId),
      // The settings object, which the config keeps while only providers or other parts change.
      revision: () =>
        appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings,
      watch: (onChange) =>
        appAtomRegistry.subscribe(serverEnvironment.configValueAtom(environmentId), onChange),
      now: Date.now,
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

/** Sends one write; a reply that never comes does not hold every later write. */
async function sendPolicy(
  update: (call: {
    readonly signal: AbortSignal;
  }) => Promise<AtomCommandResult<{ readonly accountRouting: RoutingPolicy }, unknown>>,
): Promise<RoutingSendOutcome> {
  // A write not sent by then never is.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REPLY_WAIT_MS);
  try {
    const result = await update({ signal: abort.signal });
    if (result._tag === "Success") return { _tag: "taken", stored: result.value.accountRouting };
    // Cut off, or the connection lost before a reply: the machine may have taken it.
    return abort.signal.aborted || isAtomCommandOutcomeUnknown(result)
      ? { _tag: "unknown" }
      : { _tag: "refused" };
  } catch {
    return { _tag: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Writes a machine's routing policy as a change to the newest policy known, one write at a time.
 * A write with no reply, and those refused after it, are said to be (`makeRoutingWriteQueue`).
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
  const send = (accountRouting: RoutingPolicy) =>
    sendPolicy((call) =>
      updateSettings({ environmentId, input: { patch: { accountRouting } } }, call),
    );
  const unconfirmed = () =>
    Dialog.alert(
      gt`Routing change not confirmed`,
      gt`This machine has not confirmed the change yet. Check the routing settings before changing them again.`,
    );
  const dropped = () =>
    Dialog.alert(
      gt`Could not save settings`,
      gt`This machine has not confirmed an earlier routing change, so this one was not sent. Check the routing settings and try again.`,
    );
  const write = (change: (current: RoutingPolicy) => RoutingPolicy) =>
    queueFor(environmentId).enqueue({ change, send, unconfirmed, dropped });
  return { saving, write };
}
