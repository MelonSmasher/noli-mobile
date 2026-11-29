import type { ForgeKind } from "@melonsmasher/noli-contracts";
import { FORGE_PROVIDER_NAME } from "@melonsmasher/noli-presentation/forge";
import { useIsFocused } from "@react-navigation/native";

import { useInbox } from "../../data";
import { MENU_IMAGES } from "../../ui/menu-images";
import { useTasksAvailable } from "./hooks";

export interface TasksEntry {
  /** "Tasks on GitLab" for a project on a recognised forge, else "Tasks". */
  readonly title: string;
  /** The forge's mark, or the Tasks glyph (a native menu image). */
  readonly image: string;
  readonly forge: ForgeKind | null;
}

/**
 * The thread menu's Tasks entry (desktop `SessionDock`'s tasks tool): the
 * project's forge from its repository identity
 * (`project.repository.forge`) names the provider and picks its mark, GitLab
 * or GitHub; a project without a recognised forge gets the Tasks glyph, as on
 * desktop. Null on servers without Tasks or for a thread with no project.
 */
export function useTasksEntry(machineId: string, projectId: string | null): TasksEntry | null {
  const focused = useIsFocused();
  const available = useTasksAvailable(machineId) && projectId !== null;
  // The thread screen already reads this inbox; the slot is shared.
  const inbox = useInbox(machineId, { enabled: focused && available });
  if (!available) return null;
  const forge =
    inbox.projects.find((project) => project.id === projectId)?.repository?.forge ?? null;
  return {
    title: forge ? `Tasks on ${FORGE_PROVIDER_NAME[forge]}` : "Tasks",
    image: MENU_IMAGES[forge ?? "tasks"],
    forge,
  };
}
