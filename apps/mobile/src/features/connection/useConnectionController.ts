import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@noli/contracts";

import { environmentCatalog } from "../../connection/catalog";
import {
  forgetMachine,
  forgetRetiredEnvironment,
  setMachineEnabled,
} from "../../connection/mesh/machines";
import { meshBindingOf } from "../mesh/machine-list";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * The saved environments and what the user can do to them. Environments arrive through Noli
 * Mesh pairing; relay discovery and direct pairing links are not carried (decision O2).
 */
export function useConnectionController() {
  const connectedEnvironments = useWorkspaceEnvironments();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const removeEnvironmentMutation = useAtomCommand(forgetMachine, "environment remove");
  const removeRetiredMutation = useAtomCommand(forgetRetiredEnvironment, "environment remove");
  const setEnvironmentEnabledMutation = useAtomCommand(setMachineEnabled, "environment toggle");
  const setEnvironmentPinnedMutation = useAtomCommand(
    environmentCatalog.setPinned,
    "environment pin",
  );

  // Read as the screen shows it, and named in the command: if another machine holds the
  // environment by the time Remove runs, or the machine moved, nothing is deleted. A machine's
  // earlier environment goes as Settings lets it go, checked again for its holder.
  const removeEnvironment = (environmentId: EnvironmentId) => {
    const entry = catalog.entries.get(environmentId);
    const binding = entry === undefined ? null : meshBindingOf(entry, environmentId);
    if (binding?.kind === "retired") {
      return removeRetiredMutation({ instanceId: binding.instanceId, environmentId });
    }
    return removeEnvironmentMutation(
      binding === null ? environmentId : { instanceId: binding.instanceId, environmentId },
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
