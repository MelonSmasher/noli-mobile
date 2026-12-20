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
import { environmentPresentations } from "./presentation";
import {
  makeRoutingWriteQueue,
  routingPolicyKey,
  type RoutingSendOutcome,
} from "./routing-policy-queue";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** How long a write waits for its reply, then for the machine to show what it stored. */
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

/**
 * Calls `onDelivery` on each fresh account of a machine's settings: their content changing (the
 * config keeps the settings object while only other parts change), or the machine connecting again.
 */
const watchDeliveries = (environmentId: EnvironmentId, onDelivery: () => void) => {
  let settings = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings;
  const unwatchSettings = appAtomRegistry.subscribe(
    serverEnvironment.configValueAtom(environmentId),
    (config) => {
      if (config?.settings === settings) return;
      settings = config?.settings;
      onDelivery();
    },
  );
  let phase = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId))
    ?.connection.phase;
  const unwatchConnection = appAtomRegistry.subscribe(
    environmentPresentations.presentationAtom(environmentId),
    (shown) => {
      const next = shown?.connection.phase;
      if (next === "connected" && phase !== "connected") onDelivery();
      phase = next;
    },
  );
  return () => {
    unwatchSettings();
    unwatchConnection();
  };
};

const queues = new Map<EnvironmentId, ReturnType<typeof makeRoutingWriteQueue>>();
const queueFor = (environmentId: EnvironmentId) => {
  let queue = queues.get(environmentId);
  if (queue === undefined) {
    queue = makeRoutingWriteQueue({
      read: () => shownPolicy(environmentId),
      watch: (onDelivery) => watchDeliveries(environmentId, onDelivery),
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
 * Writes a machine's routing policy as a change to the policy it shows, one write at a time,
 * each once the machine shows the one before. A write it does not confirm, and edits refused
 * after it until its settings change or it connects again, are said to be (`makeRoutingWriteQueue`).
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
