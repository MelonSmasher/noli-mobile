import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@noli/contracts";

import { environmentCatalog } from "../../connection/catalog";
import { forgetMachine, setMachineEnabled } from "../../connection/mesh/machines";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useAtomCommand } from "../../state/use-atom-command";

const MESH_CONNECTION = "mesh:";

/**
 * The saved environments and what the user can do to them. Environments arrive through Noli
 * Mesh pairing; relay discovery and direct pairing links are not carried (decision O2).
 */
export function useConnectionController() {
  const connectedEnvironments = useWorkspaceEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const removeEnvironmentMutation = useAtomCommand(forgetMachine, "environment remove");
  const setEnvironmentEnabledMutation = useAtomCommand(setMachineEnabled, "environment toggle");
  const setEnvironmentPinnedMutation = useAtomCommand(
    environmentCatalog.setPinned,
    "environment pin",
  );

  // A Mesh machine's entry names the machine shown: if another holds the environment by the time
  // Remove runs, or it moved, nothing is deleted (as Settings' Forget).
  const removeEnvironment = (environmentId: EnvironmentId) => {
    const target = catalog.entries.get(environmentId)?.target;
    const connectionId = target?._tag === "BearerConnectionTarget" ? target.connectionId : "";
    return removeEnvironmentMutation(
      connectionId.startsWith(MESH_CONNECTION)
        ? { instanceId: connectionId.slice(MESH_CONNECTION.length), environmentId }
        : environmentId,
    );
  };
  const setEnvironmentEnabled = (environmentId: EnvironmentId, enabled: boolean) =>
    setEnvironmentEnabledMutation({ environmentId, enabled });
  const setEnvironmentPinned = (environmentId: EnvironmentId, pinned: boolean) =>
    setEnvironmentPinnedMutation({ environmentId, pinned });

  return {
    connectedEnvironments,
    removeEnvironment,
    setEnvironmentEnabled,
    setEnvironmentPinned,
  };
}
