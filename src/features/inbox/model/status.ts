import type { ThreadSummary } from "@melonsmasher/noli-contracts";

import type { MachineConnecting, Shelf } from "./inbox";
import { pendingFinishLabel } from "./row-actions";
import { snoozeCountdown } from "./snooze";

const SHORT_DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

/** Compact age for a row (desktop `relativeTime`): now, 5m, 3h, 2d, 1w, then a date. */
export function relativeTime(ms: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - ms) / 1000);
  if (seconds < 45) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return SHORT_DATE.format(ms);
}

export type RowStatus =
  | { readonly kind: "working"; readonly label: "Working" }
  | { readonly kind: "needsInput"; readonly label: "Needs input" }
  | { readonly kind: "failed"; readonly label: "Failed" }
  | { readonly kind: "settling"; readonly label: "Settling" }
  | { readonly kind: "waiting"; readonly label: "Waiting on task" }
  | { readonly kind: "time"; readonly label: string };

/**
 * The thread's own activity, else the time since the last activity: braille
 * spinner + Working (accent), Needs input (warn), Failed (bad), a static
 * Settling, a muted-clock Waiting on task.
 */
export function rowStatus(
  thread: Pick<ThreadSummary, "activity" | "last_activity_ms">,
  now: number,
): RowStatus {
  switch (thread.activity) {
    case "running":
    case "starting":
      return { kind: "working", label: "Working" };
    case "needs_input":
      return { kind: "needsInput", label: "Needs input" };
    case "failed":
      return { kind: "failed", label: "Failed" };
    case "settling":
      return { kind: "settling", label: "Settling" };
    case "waiting":
      return { kind: "waiting", label: "Waiting on task" };
    case "idle":
      return { kind: "time", label: relativeTime(thread.last_activity_ms, now) };
  }
}

/** A Home row's one status on line 1 (T3 `STATUS_LABEL_BY_STATUS`, Noli's states). */
export type LineStatus =
  | RowStatus
  | { readonly kind: "offline"; readonly label: "Offline" }
  | { readonly kind: "connecting"; readonly label: "Connecting" | "Reconnecting" }
  | { readonly kind: "attention"; readonly label: "Needs attention" }
  | { readonly kind: "proposal"; readonly label: "Proposes a thread" }
  | { readonly kind: "finish"; readonly label: string };

/**
 * The one status a Home row shows, where the row used to add pills (T3 shows
 * one label or the time): a machine that isn't connected (reconnecting, or
 * offline), then what asks for you
 * (input, attention, a proposed thread, an agent's requested finish, as T3
 * puts approval and input first), then the activity, and an idle snoozed
 * thread's wake countdown.
 */
export function lineStatus(
  row: {
    readonly thread: ThreadSummary;
    readonly online: boolean;
    readonly connecting: MachineConnecting | null;
    readonly shelf: Shelf;
  },
  now: number,
): LineStatus {
  const { thread } = row;
  if (!row.online) {
    if (row.connecting === "reconnecting") return { kind: "connecting", label: "Reconnecting" };
    if (row.connecting === "connecting") return { kind: "connecting", label: "Connecting" };
    return { kind: "offline", label: "Offline" };
  }
  if (thread.activity === "needs_input") return { kind: "needsInput", label: "Needs input" };
  if (thread.needs_attention) return { kind: "attention", label: "Needs attention" };
  if (thread.pending_thread_open) return { kind: "proposal", label: "Proposes a thread" };
  const finish = pendingFinishLabel(thread);
  if (finish) return { kind: "finish", label: finish };
  if (row.shelf === "snoozed" && thread.activity === "idle") {
    return {
      kind: "time",
      label: `Snoozed · ${snoozeCountdown(thread.snoozed_until_ms ?? now, now)}`,
    };
  }
  return rowStatus(thread, now);
}

/** Status filter buckets (Home filter menu). */
export type StatusFilter = "working" | "needsYou" | "unread";

export const STATUS_FILTER_LABEL: Readonly<Record<StatusFilter, string>> = {
  working: "Working",
  needsYou: "Needs you",
  unread: "Unread",
};

export function matchesStatus(thread: ThreadSummary, filter: StatusFilter): boolean {
  switch (filter) {
    case "working":
      return thread.activity === "running" || thread.activity === "starting";
    case "needsYou":
      return (
        thread.activity === "needs_input" ||
        thread.activity === "failed" ||
        thread.needs_attention ||
        (thread.waiting_agent_count ?? 0) > 0 ||
        thread.pending_thread_open != null
      );
    case "unread":
      return thread.unread;
  }
}

/** Line 3's agent text from `active_agent_count` / `waiting_agent_count`; null with none. */
export function agentSummary(
  thread: Pick<ThreadSummary, "active_agent_count" | "waiting_agent_count">,
): string | null {
  const active = thread.active_agent_count ?? 0;
  const waiting = thread.waiting_agent_count ?? 0;
  if (active === 0 && waiting === 0) return null;
  if (active === 0) return `${waiting} waiting`;
  const running = `${active} ${active === 1 ? "agent" : "agents"}`;
  return waiting > 0 ? `${running} · ${waiting} waiting` : running;
}

/** Initials of the first two words, else the first two letters (desktop `badgeInitials`). */
export function badgeInitials(name: string): string {
  const [first = "?", second] = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return (second ? first.charAt(0) + second.charAt(0) : first.slice(0, 2)).toUpperCase();
}

/** A stable hue from the project identity, the same on every machine (desktop `badgeHue`). */
export function badgeHue(identity: string): number {
  let hue = 0;
  for (const ch of identity) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
  return hue;
}
