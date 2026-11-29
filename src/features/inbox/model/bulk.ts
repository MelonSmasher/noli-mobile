import type { ThreadSummary } from "@melonsmasher/noli-contracts";

import type { InboxRow } from "./inbox";
import type { LifecycleResult } from "./lifecycle";
import { isSnoozed } from "./snooze";

export type BulkAction = "archive" | "delete";

export interface BulkTarget {
  readonly key: string;
  readonly machineId: string;
  /** The server the batch was frozen against: a machine now answering as another is skipped. */
  readonly serverId: string | null;
  readonly threadId: string;
  /** The revision the batch was frozen at: a changed thread is skipped, never acted on. */
  readonly revision: number;
}

export interface BulkResult {
  readonly action: BulkAction;
  readonly succeeded: number;
  /** Offline, changed, or no longer settled. */
  readonly skipped: number;
  /** Refused or with an unknown result. */
  readonly failed: number;
}

/** Concurrent commands per batch (desktop BULK_CONCURRENCY). */
export const BULK_CONCURRENCY = 4;

function eligible(thread: ThreadSummary, now: number): boolean {
  return thread.state !== "archived" && thread.settlement.settled && !isSnoozed(thread, now);
}

/**
 * Freezes the settled rows matching the current search and filters when the
 * confirm sheet opens. Rows that change afterwards never join the batch.
 */
export function freezeBulk(rows: readonly InboxRow[], now: number): BulkTarget[] {
  const seen = new Set<string>();
  const targets: BulkTarget[] = [];
  for (const row of rows) {
    if (seen.has(row.key) || row.pending || !eligible(row.thread, now)) continue;
    seen.add(row.key);
    targets.push({
      key: row.key,
      machineId: row.machineId,
      serverId: row.serverId,
      threadId: row.thread.id,
      revision: row.thread.revision,
    });
  }
  return targets;
}

export function bulkConsequence(action: BulkAction): string {
  return action === "archive"
    ? "They leave the inbox; their history stays readable in Settings → Archived threads."
    : "This can't be undone. Dedicated worktrees and all their files, including uncommitted changes, are deleted. Git branches and repository checkouts are kept.";
}

export function bulkSummary(result: BulkResult): string {
  const verb = result.action === "archive" ? "Archived" : "Deleted";
  const parts = [`${verb} ${result.succeeded} ${result.succeeded === 1 ? "thread" : "threads"}`];
  if (result.skipped) parts.push(`${result.skipped} skipped (offline or changed)`);
  if (result.failed) parts.push(`${result.failed} failed`);
  return `${parts.join(" · ")}.`;
}

/**
 * Runs a frozen batch with bounded fan-out. Each target is re-checked when
 * its turn comes: offline machines, vanished rows and threads whose revision
 * moved are skipped; a stale reply counts as skipped; a refusal or unknown
 * result counts as failed and never stops the batch.
 */
export async function runBulk(
  targets: readonly BulkTarget[],
  action: BulkAction,
  deps: {
    /** The thread as the phone knows it now, and whether its machine is connected. */
    readonly current: (target: BulkTarget) => { online: boolean; thread: ThreadSummary | null };
    readonly run: (target: BulkTarget, thread: ThreadSummary) => Promise<LifecycleResult>;
    readonly now: () => number;
    readonly onProgress?: (done: number) => void;
  },
): Promise<BulkResult> {
  let succeeded = 0;
  let skipped = 0;
  let failed = 0;
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const target = targets[next++]!;
      const { online, thread } = deps.current(target);
      if (
        !online ||
        !thread ||
        thread.revision !== target.revision ||
        !eligible(thread, deps.now())
      ) {
        skipped++;
      } else {
        let result: LifecycleResult;
        try {
          result = await deps.run(target, thread);
        } catch {
          result = {
            state: "failed",
            error: { class: "internal", code: "client.error", message: "" },
          };
        }
        if (result.state === "ok") succeeded++;
        else if (result.state === "stale" || result.state === "offline") skipped++;
        else failed++;
      }
      deps.onProgress?.(++done);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(BULK_CONCURRENCY, targets.length) }, () => worker()),
  );
  return { action, succeeded, skipped, failed };
}
