import type { ThreadSummary } from "@melonsmasher/noli-contracts";

import type { Shelf } from "./inbox";

/** Every row and Session-sheet action; snooze and rename open a sheet first. */
export type RowActionId =
  | "rename"
  | "markRead"
  | "resolveAttention"
  | "snooze"
  | "unsnooze"
  | "settle"
  | "unsettle"
  | "archive"
  | "delete"
  | "approveOpen"
  | "dismissOpen"
  | "cancelFinish";

export interface RowMenuItem {
  readonly id: RowActionId;
  readonly title: string;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}

interface RowLike {
  readonly thread: ThreadSummary;
  readonly machineLabel: string;
  readonly online: boolean;
  readonly shelf: Shelf;
  readonly pending: boolean;
}

/** "Agent requested settle" for a scheduled finish: never shown as already done. */
export function pendingFinishLabel(thread: ThreadSummary): string | null {
  const finish = thread.pending_finish;
  return finish ? `Agent requested ${finish.action}` : null;
}

/**
 * The long-press menu: rename, mark read, resolve attention, snooze or
 * unsnooze, settle or unsettle, archive, delete (confirmed), plus the
 * proposal and requested-finish answers when the thread carries one.
 * An offline machine's rows keep the menu but every item is disabled with
 * the reason, so nothing is queued.
 */
export function rowMenu(row: RowLike): RowMenuItem[] {
  const { thread } = row;
  const items: RowMenuItem[] = [];
  if (thread.pending_thread_open) {
    items.push(
      {
        id: "approveOpen",
        title: "Open proposed thread",
        subtitle: thread.pending_thread_open.title,
      },
      { id: "dismissOpen", title: "Dismiss proposal" },
    );
  }
  const finish = pendingFinishLabel(thread);
  if (finish)
    items.push({ id: "cancelFinish", title: "Cancel requested finish", subtitle: finish });
  items.push({ id: "rename", title: "Rename…" });
  if (thread.unread) items.push({ id: "markRead", title: "Mark read" });
  if (thread.needs_attention) items.push({ id: "resolveAttention", title: "Resolve attention" });
  items.push(
    row.shelf === "snoozed"
      ? { id: "unsnooze", title: "Unsnooze" }
      : { id: "snooze", title: "Snooze…", subtitle: "Hides it; work keeps running" },
    thread.settlement.settled
      ? { id: "unsettle", title: "Unsettle" }
      : { id: "settle", title: "Settle" },
    { id: "archive", title: "Archive" },
    { id: "delete", title: "Delete…", subtitle: `On ${row.machineLabel}`, destructive: true },
  );
  if (row.online && !row.pending) return items;
  const reason = row.online ? "Waiting for the last change" : `${row.machineLabel} is offline`;
  return items.map((item) => ({ ...item, disabled: true, subtitle: reason }));
}

export interface RowSwipe {
  readonly id: Extract<RowActionId, "snooze" | "unsnooze" | "settle" | "unsettle" | "archive">;
  readonly label: string;
  readonly tone: "accent" | "warn" | "bad" | "neutral";
}

/**
 * Trailing swipe actions, the first being the full-swipe action: Settle,
 * Snooze, Archive on Active; Unsnooze, Archive on Snoozed; Unsettle, Archive
 * on Settled. None for an offline machine or a row still changing.
 */
export function rowSwipes(row: RowLike): RowSwipe[] {
  if (!row.online || row.pending) return [];
  const archive: RowSwipe = { id: "archive", label: "Archive", tone: "bad" };
  switch (row.shelf) {
    case "snoozed":
      return [{ id: "unsnooze", label: "Unsnooze", tone: "warn" }, archive];
    case "settled":
      return [{ id: "unsettle", label: "Unsettle", tone: "neutral" }, archive];
    case "active":
      return [
        { id: "settle", label: "Settle", tone: "accent" },
        { id: "snooze", label: "Snooze", tone: "warn" },
        archive,
      ];
  }
}
