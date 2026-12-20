import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RoutingPolicy } from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";
import { type LastRoutingWrite, routingPolicyBase, routingPolicyKey } from "./routing-policy-base";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** Routing policy writes queued or in flight, per machine. */
const routingWritesAtom = Atom.make<ReadonlyMap<EnvironmentId, number>>(
  new Map<EnvironmentId, number>(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:routing-policy-writes"));

function countWrite(environmentId: EnvironmentId, change: 1 | -1): void {
  const next = new Map(appAtomRegistry.get(routingWritesAtom));
  const count = (next.get(environmentId) ?? 0) + change;
  if (count > 0) next.set(environmentId, count);
  else next.delete(environmentId);
  appAtomRegistry.set(routingWritesAtom, next);
}

const lastWrites = new Map<EnvironmentId, LastRoutingWrite>();
/** Each machine's writes, in order: one lands before the next is sent. */
const queues = new Map<EnvironmentId, Promise<void>>();

/**
 * Writes a machine's whole routing policy. Each write changes the latest policy, its own last
 * write included, and writes go one at a time, so a change never undoes the one before it.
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
  const write = (change: (current: RoutingPolicy) => RoutingPolicy) => {
    // Read from the registry, not the render: two taps before the next render build on each other.
    const shown = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings
      .accountRouting;
    if (shown === undefined) return false;
    const accountRouting = change(routingPolicyBase(shown, lastWrites.get(environmentId)));
    const entry: LastRoutingWrite = { written: accountRouting, over: routingPolicyKey(shown) };
    lastWrites.set(environmentId, entry);
    countWrite(environmentId, 1);
    const sent = (queues.get(environmentId) ?? Promise.resolve())
      .then(() => updateSettings({ environmentId, input: { patch: { accountRouting } } }))
      .then((result) => {
        // Refused, it changed nothing: the next write starts from the machine's policy again.
        if (result._tag === "Failure" && lastWrites.get(environmentId) === entry) {
          lastWrites.delete(environmentId);
        }
      })
      .catch(() => undefined)
      .finally(() => countWrite(environmentId, -1));
    queues.set(environmentId, sent);
    return true;
  };
  return { saving, write };
}
