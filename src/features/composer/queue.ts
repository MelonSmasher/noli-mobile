import type {
  ImageAttachment,
  MessageQueue,
  QueueHold,
  UiCommand,
} from "@melonsmasher/noli-contracts";
import {
  CONTEXT_APPENDIX_MARKER,
  contextDisplayText,
} from "@melonsmasher/noli-presentation/composer";

/*
 * The server-owned message queue (noli `MessageQueue`, `lib.rs:1428-1436`):
 * presentation and the revision-checked commands of desktop
 * `composer-queue.ts` / `store.queuedCommand`. Every edit carries the queue
 * revision the user saw, so the server refuses one that raced another client
 * (`conflict/revision.stale`) or a message that already started
 * (`conflict/queued.gone`).
 */

/** Rows mounted when the queue opens, and the most one "+N more" action adds. */
export const QUEUE_PAGE_ROWS = 20;
/** Characters a one-line queue row keeps. */
export const QUEUE_PREVIEW_CHARS = 240;
/** Source characters one preview reads. */
export const QUEUE_PREVIEW_SCAN = 2048;

export const EMPTY_QUEUE: MessageQueue = { revision: 0, items: [], held: null };

/** Desktop `queuePreview`: literal, one line, bounded however long the source is. */
export function queuePreview(source: string): string {
  const window = QUEUE_PREVIEW_SCAN + CONTEXT_APPENDIX_MARKER.length;
  const head = source.length > window ? source.slice(0, window) : source;
  const display =
    head.length < source.length && !head.includes(CONTEXT_APPENDIX_MARKER)
      ? head
      : contextDisplayText(source);
  const cut = display.length > QUEUE_PREVIEW_SCAN;
  const line = (cut ? display.slice(0, QUEUE_PREVIEW_SCAN) : display).replace(/\s+/g, " ").trim();
  if (!cut && line.length <= QUEUE_PREVIEW_CHARS) return line;
  let end = Math.min(line.length, QUEUE_PREVIEW_CHARS);
  const last = line.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${line.slice(0, end).trimEnd()}…`;
}

/** Desktop `queueMoveTarget`: the `before_id` after removing the moving row; undefined = no move. */
export function queueMoveTarget(
  ids: readonly string[],
  id: string,
  destination: number,
): string | null | undefined {
  const from = ids.indexOf(id);
  if (from < 0) return undefined;
  const to = Math.max(0, Math.min(ids.length - 1, destination));
  if (from === to) return undefined;
  return ids.filter((value) => value !== id)[to] ?? null;
}

export interface QueueDraft {
  readonly text: string;
  readonly images: readonly ImageAttachment[];
}

/**
 * Desktop `endQueueEdit`: the composer gets back what was stashed, except a
 * message that is gone while nothing was stashed keeps the edited text.
 */
export function endQueueEdit(
  stashed: QueueDraft,
  edited: QueueDraft,
  reason: "save" | "cancel" | "gone",
): QueueDraft {
  return reason === "gone" && !stashed.text.trim() && stashed.images.length === 0
    ? edited
    : stashed;
}

export const HOLD_REASON: Record<QueueHold, string> = {
  restarted: "a server restart",
  stopped: "the agent was stopped",
  failed: "a failed turn",
};

export type QueueAction =
  | { readonly kind: "remove"; readonly id: string }
  | { readonly kind: "move"; readonly id: string; readonly beforeId: string | null }
  | { readonly kind: "steer"; readonly id: string; readonly turnId: string }
  | { readonly kind: "resume" }
  | {
      readonly kind: "edit";
      readonly id: string;
      readonly text: string;
      readonly contextSource: string | null;
      readonly images: readonly ImageAttachment[];
    };

/** The UiCommand of a queue action against the revision the user saw. */
export function queueCommand(threadId: string, revision: number, action: QueueAction): UiCommand {
  switch (action.kind) {
    case "remove":
      return {
        command: "queued.remove",
        thread_id: threadId,
        id: action.id,
        expected_revision: revision,
      };
    case "move":
      return {
        command: "queued.move",
        thread_id: threadId,
        id: action.id,
        before_id: action.beforeId,
        expected_revision: revision,
      };
    case "steer":
      return {
        command: "queued.steer",
        thread_id: threadId,
        id: action.id,
        expected_revision: revision,
        turn_id: action.turnId,
      };
    case "resume":
      return { command: "queued.resume", thread_id: threadId };
    case "edit":
      return {
        command: "queued.edit",
        thread_id: threadId,
        id: action.id,
        text: action.text,
        context_source: action.contextSource,
        images: [...action.images],
        expected_revision: revision,
      };
  }
}

/** Server refusals the queue explains in its own words. */
export function queueErrorMessage(code: string, message: string): string {
  if (code === "queued.gone") return "This queued message already started or was removed.";
  if (code === "revision.stale")
    return "The queue changed on another device. Review it and try again.";
  return message;
}
