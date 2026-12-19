import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RoutingPolicy } from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";
import { useAtomCommand } from "./use-atom-command";

/** Machines with a routing policy write in flight. */
const routingWritesAtom = Atom.make<ReadonlySet<EnvironmentId>>(new Set<EnvironmentId>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:routing-policy-writes"),
);

function setWriting(environmentId: EnvironmentId, writing: boolean): void {
  const next = new Set(appAtomRegistry.get(routingWritesAtom));
  if (writing) next.add(environmentId);
  else next.delete(environmentId);
  appAtomRegistry.set(routingWritesAtom, next);
}

/**
 * Writes a machine's whole routing policy, one write at a time across every screen: each write
 * replaces the policy, so a second one built before the first lands would undo it.
 */
export function useRoutingPolicyWriter(environmentId: EnvironmentId): {
  readonly saving: boolean;
  readonly write: (policy: RoutingPolicy) => void;
} {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "routing policy update",
    reportFailure: true,
  });
  const saving = useAtomValue(routingWritesAtom).has(environmentId);
  const write = (policy: RoutingPolicy) => {
    // Read from the registry, not the render: two taps before the next render must not both write.
    if (appAtomRegistry.get(routingWritesAtom).has(environmentId)) return;
    setWriting(environmentId, true);
    void updateSettings({
      environmentId,
      input: { patch: { accountRouting: policy } },
    }).finally(() => setWriting(environmentId, false));
  };
  return { saving, write };
}
