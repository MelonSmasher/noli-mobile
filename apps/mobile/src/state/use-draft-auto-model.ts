import type { ModelSelection, ServerConfig } from "@noli/contracts";

import { draftOnAuto, useAutoModelChoice } from "./auto-model-picks";

/**
 * Whether a new-task draft is on Auto (`draftOnAuto`), for the draft's key and saved model; never
 * without a key, which an existing thread's composer leaves out.
 */
export function useDraftAutoModel(
  draftKey: string | null,
  serverConfig: ServerConfig | null | undefined,
  draftModelSelection: ModelSelection | null | undefined,
): boolean {
  const choice = useAutoModelChoice(draftKey);
  // Only a new task's draft: an existing thread's composer passes none, and keeps its own model.
  if (draftKey === null) return false;
  return draftOnAuto({
    offered: serverConfig?.autoModel === true,
    choice,
    draftModelSelection,
    forNewThreads: serverConfig?.settings.accountRouting.autoModel.forNewThreads === true,
  });
}
