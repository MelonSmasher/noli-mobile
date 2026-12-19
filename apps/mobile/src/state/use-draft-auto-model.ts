import type { ModelSelection, ServerConfig } from "@noli/contracts";

import { resolveAutoModelPicked, useAutoModelChoice } from "./auto-model-picks";

/**
 * Whether a new-task draft is on Auto. "Auto for new threads" applies only to a draft without a
 * model of its own (`draftModelSelection`): a model picked for it is saved with the draft and
 * outlives a restart, as the desktop seeds that setting only when a draft is made.
 */
export function useDraftAutoModel(
  draftKey: string | null,
  serverConfig: ServerConfig | null | undefined,
  draftModelSelection: ModelSelection | null | undefined,
): boolean {
  const choice = useAutoModelChoice(draftKey);
  return resolveAutoModelPicked({
    offered: serverConfig?.autoModel === true,
    choice,
    forNewThreads:
      draftModelSelection == null &&
      serverConfig?.settings.accountRouting?.autoModel?.forNewThreads === true,
  });
}
