import type { ThreadStructure } from "@noli/client-runtime/state/models";
import type {
  ChatAttachment,
  MessageId,
  OrchestrationMessageContext,
  OrchestrationV2Run,
  RunId,
  ThreadId,
} from "@noli/contracts";

export interface PrewalkSuggestion {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context: OrchestrationMessageContext | undefined;
}

const ACTIVE: Partial<Record<OrchestrationV2Run["status"], true>> = {
  starting: true,
  running: true,
};

/**
 * The running turn automatic prewalk offers to restart as Plan first (`suggest`), as on the
 * desktop. Only while it has changed no file and was not steered: restarting would leave partial
 * edits or drop a steer.
 */
export function prewalkSuggestionFor(
  projection: Pick<ThreadStructure, "runs" | "turnItems" | "messages" | "checkpoints">,
): PrewalkSuggestion | null {
  const run = projection.runs.findLast((candidate) => ACTIVE[candidate.status] === true);
  if (
    run === undefined ||
    run.prewalkSuggested === undefined ||
    run.prewalkSuggested.restart === true ||
    projection.runs.some(
      (candidate) => candidate.ordinal > run.ordinal && candidate.status !== "rolled_back",
    ) ||
    projection.turnItems.some(
      (item) =>
        item.runId === run.id &&
        (item.type === "file_change" ||
          (item.type === "user_message" && item.inputIntent === "steer")),
    ) ||
    projection.checkpoints.some(
      (checkpoint) =>
        checkpoint.runId === run.id &&
        checkpoint.conversationOnly !== true &&
        checkpoint.files.length > 0,
    )
  ) {
    return null;
  }
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  if (message === undefined) return null;
  return {
    runId: run.id,
    threadId: run.threadId,
    text: message.text,
    attachments: message.attachments,
    context: message.context,
  };
}

/** The restart Plan first sends: the same prompt queued as Plan first, then the turn stops. */
export function prewalkRestartInputs(suggestion: PrewalkSuggestion, messageId: MessageId) {
  return {
    start: {
      threadId: suggestion.threadId,
      message: {
        messageId,
        role: "user" as const,
        text: suggestion.text,
        attachments: suggestion.attachments,
        ...(suggestion.context === undefined ? {} : { context: suggestion.context }),
      },
      planFirst: true as const,
      dispatchMode: "queue" as const,
    },
    interrupt: { threadId: suggestion.threadId, runId: suggestion.runId },
  };
}
