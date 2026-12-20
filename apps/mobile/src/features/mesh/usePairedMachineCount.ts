import { useAtomValue } from "@effect/atom-react";

import { NoliMesh } from "../../../modules/noli-mesh";
import { environmentCatalog } from "../../connection/catalog";
import {
  forgettingBindingsAtom,
  pendingMachinesAtom,
  storedMachinesAtom,
} from "../../connection/mesh/machines";
import { meshMachines } from "./machine-list";

/**
 * How many machines Settings' Machines list shows, by the same rules. The node's status is its last
 * snapshot, read and not followed: the follower keeps it current, and Settings opens nothing.
 */
export function usePairedMachineCount(): number {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const stored = useAtomValue(storedMachinesAtom);
  const pending = useAtomValue(pendingMachinesAtom);
  const forgetting = useAtomValue(forgettingBindingsAtom);
  return meshMachines({
    status: NoliMesh.latest()?.status ?? null,
    entries: catalog.entries,
    stored,
    pending,
    forgetting,
  }).machines.length;
}
