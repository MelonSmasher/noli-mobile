import type { EnvironmentId } from "@noli/contracts";

import { environmentCatalog } from "../../connection/catalog";
import { forgetMachine, setMachineEnabled } from "../../connection/mesh/machines";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * The saved environments and what the user can do to them. Environments arrive through Noli
 * Mesh pairing; relay discovery and direct pairing links are not carried (decision O2).
 */
export function useConnectionController() {
  const connectedEnvironments = useWorkspaceEnvironments();
  const removeEnvironmentMutation = useAtomCommand(forgetMachine, "environment remove");
  const setEnvironmentEnabledMutation = useAtomCommand(setMachineEnabled, "environment toggle");
  const setEnvironmentPinnedMutation = useAtomCommand(
    environmentCatalog.setPinned,
    "environment pin",
  );

  const removeEnvironment = (environmentId: EnvironmentId) =>
    removeEnvironmentMutation(environmentId);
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
