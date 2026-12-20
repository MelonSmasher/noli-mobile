import type { ModelSelection, ServerConfig } from "@noli/contracts";

import { draftOnAuto, useAutoModelChoice } from "./auto-model-picks";

/**
 * Whether a new-task draft is on Auto (`draftOnAuto`), for the draft's key, its choice and saved
 * model; never without a key, which an existing thread's composer leaves out. The one rule both
 * the hook and the new-task flow read, so the composer and the send agree.
 */
export function draftOnAutoFor(input: {
  readonly draftKey: string | null;
  readonly serverConfig: ServerConfig | null | undefined;
  readonly choice: boolean | undefined;
  readonly draftModelSelection: ModelSelection | null | undefined;
}): boolean {
  // Only a new task's draft: an existing thread's composer passes none, and keeps its own model.
  if (input.draftKey === null) return false;
  return draftOnAuto({
    offered: input.serverConfig?.autoModel === true,
    choice: input.choice,
    draftModelSelection: input.draftModelSelection,
    forNewThreads: input.serverConfig?.settings.accountRouting.autoModel.forNewThreads === true,
  });
}

export function useDraftAutoModel(
  draftKey: string | null,
  serverConfig: ServerConfig | null | undefined,
  draftModelSelection: ModelSelection | null | undefined,
): boolean {
  const choice = useAutoModelChoice(draftKey);
  return draftOnAutoFor({ draftKey, serverConfig, choice, draftModelSelection });
}
