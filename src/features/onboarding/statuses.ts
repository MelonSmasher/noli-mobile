import { useMemo } from "react";

import type { ConnectionStatus } from "../../ui/ConnectionStatusPill";
import { useMachineSnapshot, useNodeStatus } from "./hooks";
import { machineList } from "./machines";
import { useMeshPort } from "./port";

/**
 * Every paired machine's status in the shared vocabulary, keyed by its
 * instance id: the same one Settings → Machines shows, Key changed included
 * (Home's brand mark aggregates it).
 */
export function usePairedMachineStatuses(): ReadonlyMap<string, ConnectionStatus> {
  const port = useMeshPort();
  const snapshot = useNodeStatus(port);
  const machines = useMachineSnapshot(port);
  return useMemo(() => {
    if (!snapshot) return new Map();
    return new Map(
      machineList(snapshot.status, machines).paired.map((machine) => [
        machine.instanceId,
        machine.status,
      ]),
    );
  }, [snapshot, machines]);
}
