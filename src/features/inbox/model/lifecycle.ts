import type { ThreadSummary, UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";

import { asServerError, isOffline, isStale, type ServerError } from "./errors";
import { overlayScope, type InboxOverlays, type PendingChange } from "./overlays";

export type LifecycleAction =
  | { readonly kind: "rename"; readonly title: string }
  | { readonly kind: "snooze"; readonly untilMs: number }
  | { readonly kind: "unsnooze" }
  | { readonly kind: "settle" }
  | { readonly kind: "unsettle" }
  | { readonly kind: "archive" }
  | { readonly kind: "unarchive" }
  | { readonly kind: "delete" }
  | { readonly kind: "markRead" }
  | { readonly kind: "resolveAttention" }
  | { readonly kind: "approveOpen"; readonly requestId: string }
  | { readonly kind: "dismissOpen"; readonly requestId: string }
  | { readonly kind: "cancelFinish"; readonly requestId: string };

export type LifecycleKind = LifecycleAction["kind"];

/** The action's name in notices and confirmations. */
export const ACTION_LABEL: Readonly<Record<LifecycleKind, string>> = {
  rename: "Rename",
  snooze: "Snooze",
  unsnooze: "Unsnooze",
  settle: "Settle",
  unsettle: "Unsettle",
  archive: "Archive",
  unarchive: "Unarchive",
  delete: "Delete",
  markRead: "Mark read",
  resolveAttention: "Resolve attention",
  approveOpen: "Open proposed thread",
  dismissOpen: "Dismiss proposed thread",
  cancelFinish: "Cancel requested finish",
};

/** `data.mutate`'s outcome (src/data `MutationOutcome`), structurally. */
export type MutationOutcomeLike =
  /** `result` is null when the command ran but the server no longer has its result. */
  | { readonly state: "succeeded"; readonly result: UiCommandResult | null }
  | { readonly state: "failed"; readonly error: ServerError }
  | { readonly state: "unresolved"; readonly commandId: string };

export type Mutate = (
  machineId: string,
  command: UiCommand,
  opts?: { expected?: number | null },
) => Promise<MutationOutcomeLike>;

export type LifecycleResult =
  /** `thread` is the server's row (null after delete); `created` is a thread an approval opened. */
  | {
      readonly state: "ok";
      readonly thread: ThreadSummary | null;
      readonly created?: ThreadSummary;
    }
  | { readonly state: "stale"; readonly error: ServerError }
  | { readonly state: "failed"; readonly error: ServerError }
  /** The command may have run; the operation journal settles it (useOperations). */
  | { readonly state: "unresolved"; readonly commandId: string }
  /** Nothing was sent: the machine is not connected. */
  | { readonly state: "offline" };

export function lifecycleCommand(threadId: string, action: LifecycleAction): UiCommand {
  const thread_id = threadId;
  switch (action.kind) {
    case "rename":
      return { command: "threads.rename", thread_id, title: action.title.trim() };
    case "snooze":
      return { command: "threads.snooze", thread_id, until_ms: action.untilMs };
    case "unsnooze":
      return { command: "threads.unsnooze", thread_id };
    case "settle":
      return { command: "threads.settle", thread_id };
    case "unsettle":
      return { command: "threads.unsettle", thread_id };
    case "archive":
      return { command: "threads.archive", thread_id };
    case "unarchive":
      return { command: "threads.unarchive", thread_id };
    case "delete":
      return { command: "threads.delete", thread_id };
    case "markRead":
      return { command: "threads.mark_read", thread_id };
    case "resolveAttention":
      return { command: "threads.resolve_attention", thread_id };
    case "approveOpen":
      return { command: "threads.approve_open", thread_id, request_id: action.requestId };
    case "dismissOpen":
      return { command: "threads.dismiss_open", thread_id, request_id: action.requestId };
    case "cancelFinish":
      return { command: "threads.cancel_finish", thread_id, request_id: action.requestId };
  }
}

/**
 * What the row shows while the command runs (desktop `#threadUpdate`
 * overlays): a settled, snoozed, archived or deleted row leaves its shelf at
 * once and a failure brings it back. Unarchive has none: archived rows are
 * not in the inbox, and the reply's row adds it.
 */
export function pendingChange(
  thread: ThreadSummary,
  action: LifecycleAction,
  now: number,
): PendingChange | null {
  switch (action.kind) {
    case "rename":
      return { patch: { title: action.title.trim() }, removed: false };
    case "snooze":
      return { patch: { snoozed_until_ms: action.untilMs }, removed: false };
    case "unsnooze":
      return { patch: { snoozed_until_ms: null }, removed: false };
    case "settle":
      return {
        patch: {
          settlement: { ...thread.settlement, settled: true, settled_ms: now, reason: "manual" },
        },
        removed: false,
      };
    case "unsettle":
      return {
        patch: {
          settlement: {
            ...thread.settlement,
            settled: false,
            settled_ms: null,
            reason: null,
            kept_active: true,
          },
        },
        removed: false,
      };
    case "archive":
    case "delete":
      return { patch: {}, removed: true };
    case "markRead":
      return { patch: { unread: false }, removed: false };
    case "resolveAttention":
      return { patch: { needs_attention: false, attention_reason: null }, removed: false };
    case "approveOpen":
    case "dismissOpen":
      return { patch: { pending_thread_open: null }, removed: false };
    case "cancelFinish":
      return { patch: { pending_finish: null }, removed: false };
    case "unarchive":
      return null;
  }
}

/**
 * The revision a command is guarded with. Rename carries the row it was typed
 * against (desktop); a bulk batch carries each frozen target's. Single
 * settle, archive, snooze and delete stay unguarded like desktop: a working
 * thread's revision moves with every event, so a guard would refuse them.
 */
export function expectedRevision(
  thread: ThreadSummary,
  action: LifecycleAction,
  frozen: number | null,
): number | null {
  if (frozen !== null) return frozen;
  return action.kind === "rename" ? thread.revision : null;
}

/**
 * Runs one lifecycle command through the operation journal (`data.mutate`)
 * and reports the server's authoritative row. The overlay shows the change
 * meanwhile and gives way to the reply's row; stale, failed and unresolved
 * results revert it, so nothing claims success that the server didn't return.
 */
export async function runLifecycle(
  deps: { readonly mutate: Mutate; readonly overlays: InboxOverlays; readonly now: () => number },
  /** The machine, and the server answering for it when the command was issued. */
  at: { readonly machineId: string; readonly serverId: string | null },
  thread: ThreadSummary,
  action: LifecycleAction,
  frozenRevision: number | null = null,
): Promise<LifecycleResult> {
  const { machineId } = at;
  const scope = overlayScope(machineId, at.serverId);
  const change = pendingChange(thread, action, deps.now());
  const overlay = change ? deps.overlays.begin(scope, thread.id, change) : null;
  // When this command was issued: a removal seen after it outranks its reply.
  const issued = overlay ?? deps.overlays.ticket();
  let reply: ThreadSummary | "deleted" | null = null;
  const finish = () => {
    if (overlay !== null) {
      deps.overlays.finish(scope, thread.id, overlay, reply);
    } else if (reply && reply !== "deleted") {
      deps.overlays.accept(scope, reply, issued);
    }
  };
  let outcome: MutationOutcomeLike;
  try {
    outcome = await deps.mutate(machineId, lifecycleCommand(thread.id, action), {
      expected: expectedRevision(thread, action, frozenRevision),
    });
  } catch (error) {
    finish();
    if (isOffline(error)) return { state: "offline" };
    return {
      state: "failed",
      error: asServerError(error) ?? {
        class: "internal",
        code: "client.error",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  if (outcome.state === "unresolved") {
    finish();
    return { state: "unresolved", commandId: outcome.commandId };
  }
  if (outcome.state === "failed") {
    finish();
    return isStale(outcome.error)
      ? { state: "stale", error: outcome.error }
      : { state: "failed", error: outcome.error };
  }
  const { result } = outcome;
  if (result === null) {
    // It ran; the server pruned the reply. A delete is still a delete; any
    // other row comes from the stream rather than a reply row.
    if (action.kind === "delete") reply = "deleted";
    finish();
    return { state: "ok", thread: null };
  }
  if (result.command === "threads.delete") {
    reply = "deleted";
    finish();
    return { state: "ok", thread: null };
  }
  if (result.command === "threads.approve_open") {
    reply = result.result.source;
    finish();
    deps.overlays.accept(scope, result.result.created, issued);
    return { state: "ok", thread: result.result.source, created: result.result.created };
  }
  if ("result" in result && isThreadSummary(result.result)) {
    reply = result.result;
    finish();
    return { state: "ok", thread: result.result };
  }
  finish();
  return {
    state: "failed",
    error: {
      class: "internal",
      code: "client.unexpected_result",
      message: `The server answered ${result.command}.`,
    },
  };
}

function isThreadSummary(value: unknown): value is ThreadSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ThreadSummary).id === "string" &&
    typeof (value as ThreadSummary).revision === "number" &&
    typeof (value as ThreadSummary).settlement === "object"
  );
}
