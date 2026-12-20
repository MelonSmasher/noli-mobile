import { useAtomValue } from "@effect/atom-react";

import { useMeshStatus } from "../../../modules/noli-mesh";
import { environmentCatalog } from "../../connection/catalog";
import {
  forgettingBindingsAtom,
  pendingMachinesAtom,
  storedMachinesAtom,
} from "../../connection/mesh/machines";
import { meshMachines } from "./machine-list";

/**
 * How many machines Settings' Machines list shows, by the same rules. Following the node's status
 * opens nothing: it shares the status stream the follower already reads.
 */
export function usePairedMachineCount(): number {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const stored = useAtomValue(storedMachinesAtom);
  const pending = useAtomValue(pendingMachinesAtom);
  const forgetting = useAtomValue(forgettingBindingsAtom);
  const status = useMeshStatus()?.status ?? null;
  return meshMachines({
    status,
    entries: catalog.entries,
    stored,
    pending,
    forgetting,
  }).machines.length;
}
