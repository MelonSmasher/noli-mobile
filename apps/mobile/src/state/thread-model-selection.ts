import { runAtomCommand, squashAtomCommandFailure } from "@noli/client-runtime/state/runtime";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  isAutoModelSelection,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2Run,
  type ThreadId,
} from "@noli/contracts";
import { openPrewalkRun } from "@noli/shared/orchestrationV2ThreadError";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "./atom-registry";
import { disarmPlanFirst } from "./plan-first-arms";
import { activeComposerDraftKey, getQueuedRunEdit, isQueuedRunEditSaving } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  releaseComposerDraftModelSelection,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

/** Sets an existing thread's pick on the thread, so any next turn runs on it. */
export function selectThreadModel(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  value: ModelSelection,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  // Its own object, so an older reply for an equal pick cannot release this one.
  const modelSelection = { ...value };
  const draftKey = activeComposerDraftKey(
    threadKey,
    ref.draftKey ?? threadKey,
    getQueuedRunEdit(threadKey),
  );
  if (draftKey !== threadKey && isQueuedRunEditSaving(threadKey)) return;
  updateComposerDraftSettings(draftKey, { modelSelection });
  if (draftKey !== threadKey) return;
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  // Another instance replaces the live session, which may hold an open question; that pick
  // still waits for a sent message.
  // A thread whose first message Auto still holds takes any model: the pick stops Auto's choice.
  if (
    !thread ||
    (thread.modelSelection.instanceId !== modelSelection.instanceId &&
      !isAutoModelSelection(thread.modelSelection)) ||
    !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
  ) {
    return;
  }
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // Released on the reply, so a later change from another client shows.
    if (result._tag === "Success") {
      releaseComposerDraftModelSelection(threadKey, modelSelection);
    } else {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg`This model pick was not saved. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    }
  });
}

/**
 * A model the user picks wins over Plan first, as on the desktop: it disarms the thread's next
 * turn and ends a plan whose implementation has not started.
 */
export function leavePlanFirstForModelPick(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  runs: ReadonlyArray<OrchestrationV2Run>,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  // A pick for a queued message being edited is that message's, not the thread's next turn.
  if (
    activeComposerDraftKey(threadKey, ref.draftKey ?? threadKey, getQueuedRunEdit(threadKey)) !==
    threadKey
  )
    return;
  disarmPlanFirst(threadKey);
  const run = openPrewalkRun(runs);
  if (run === undefined || !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope))
    return;
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.cancelPrewalk,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, runId: run.id } },
    { label: "cancel prewalk", reportFailure: true, reportDefect: true },
  );
}
