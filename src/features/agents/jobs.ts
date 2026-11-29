import type { BackgroundJob, JobCancelled, UiCommandResult } from "@melonsmasher/noli-contracts";

import type { StatusKind } from "../../brand";

/*
 * Cancelling one background job (`jobs.cancel`, desktop SettlingBanner) and
 * what the phone may claim about it. The server's answer only says it asked
 * the bridge; the job is gone when the live `Work` snapshot stops listing it,
 * and only then is it Cancelled. A timeout, a dropped connection or an
 * unconfirmed command leaves it uncertain until a live snapshot settles it
 * either way. Nothing is retried or queued for later.
 */

/** How long a confirmed cancel may wait for the job to leave the live work list. */
export const CLEANUP_TIMEOUT_MS = 15_000;

export type JobCancel =
  /** The command is on its way. */
  | { readonly phase: "cancelling"; readonly label: string; readonly startedMs: number }
  /** The bridge accepted it; waiting for the live work list to drop the job. */
  | { readonly phase: "confirming"; readonly label: string; readonly sinceMs: number }
  /** The live work list dropped the job after a confirmed cancel. */
  | { readonly phase: "cancelled"; readonly label: string }
  /** The server refused, or said the job wasn't cancelled. */
  | { readonly phase: "refused"; readonly label: string; readonly message: string }
  /**
   * Nobody knows yet: no answer, no cleanup in time, or the connection dropped.
   * `seen` is the work report current when it became uncertain; only a later
   * report settles it.
   */
  | {
      readonly phase: "uncertain";
      readonly label: string;
      readonly message: string;
      readonly seen: object | null;
    }
  /** An uncertain cancel whose job a later live snapshot no longer lists. */
  | { readonly phase: "ended"; readonly label: string };

/** What the phone currently sees of the session's work. */
export interface WorkObservation {
  /** A current live stream on a connected machine; retained values do not count. */
  readonly live: boolean;
  /** Job ids in the latest `Work` snapshot; null when the bridge hasn't reported any. */
  readonly jobIds: ReadonlySet<string> | null;
  /** The latest work report itself; a new report is a new object. */
  readonly report: object | null;
  readonly nowMs: number;
}

/** What a `jobs.cancel` mutation settled as (the data layer's and the composer port's outcomes both fit). */
export type CancelOutcome =
  | { readonly state: "succeeded"; readonly result: UiCommandResult | null }
  | { readonly state: "failed"; readonly error: { readonly message: string } }
  | { readonly state: "unresolved" };

/** The state after the cancel command settles. */
export function afterOutcome(
  cancel: JobCancel,
  outcome: CancelOutcome,
  work: WorkObservation,
): JobCancel {
  if (cancel.phase !== "cancelling") return cancel;
  const { label } = cancel;
  if (outcome.state === "failed")
    return { phase: "refused", label, message: outcome.error.message };
  if (outcome.state === "unresolved")
    return {
      phase: "uncertain",
      label,
      message: "The machine didn't confirm the cancel.",
      seen: work.report,
    };
  const result = outcome.result as Extract<UiCommandResult, { command: "jobs.cancel" }> | null;
  const cancelled: JobCancelled | undefined = result?.result;
  // A pruned result means the command ran; the work list will say what happened.
  if (cancelled && !cancelled.cancelled)
    return {
      phase: "refused",
      label,
      message: "The job had already finished or couldn't be cancelled.",
    };
  return { phase: "confirming", label, sinceMs: work.nowMs };
}

/** The state the live work list puts the cancel in. Idempotent; call on every observation. */
export function reconcile(
  cancel: JobCancel,
  jobId: string,
  work: WorkObservation,
): JobCancel | null {
  const listed = work.jobIds?.has(jobId) ?? null;
  switch (cancel.phase) {
    case "confirming":
      if (!work.live)
        return {
          phase: "uncertain",
          label: cancel.label,
          message: "The connection dropped before the job was seen to stop.",
          seen: work.report,
        };
      if (listed === false) return { phase: "cancelled", label: cancel.label };
      if (work.nowMs - cancel.sinceMs >= CLEANUP_TIMEOUT_MS)
        return {
          phase: "uncertain",
          label: cancel.label,
          message: "The machine accepted the cancel, but the job is still listed.",
          seen: work.report,
        };
      return cancel;
    case "uncertain":
      // Only a report newer than the one it became uncertain under, on a live stream.
      if (!work.live || listed === null || work.report === cancel.seen) return cancel;
      // Gone: it ended, whether by this cancel or by itself. Still listed: it runs; Cancel is offered again.
      return listed ? null : { phase: "ended", label: cancel.label };
    default:
      return cancel;
  }
}

/** One glyph and one tensed sentence per state (one status indicator per row). */
export function cancelPresentation(cancel: JobCancel): {
  readonly kind: StatusKind;
  readonly text: string;
} {
  switch (cancel.phase) {
    case "cancelling":
    case "confirming":
      return { kind: "running", text: `Cancelling ${cancel.label}` };
    case "cancelled":
      return { kind: "stopped", text: `Cancelled ${cancel.label}` };
    case "refused":
      return { kind: "failed", text: `Couldn't cancel ${cancel.label}` };
    case "uncertain":
      return { kind: "unknown", text: `Cancel of ${cancel.label} not confirmed` };
    case "ended":
      return { kind: "stopped", text: `${cancel.label} ended` };
  }
}

/** A job's own label for sentences: its label, or its kind when it has none. */
export function jobLabel(job: Pick<BackgroundJob, "label" | "kind">): string {
  return job.label.trim() || `${job.kind} job`;
}

export interface JobRow {
  readonly id: string;
  /** The live job, while the work list still has it. */
  readonly job: BackgroundJob | null;
  readonly cancel: JobCancel | null;
  readonly kind: StatusKind;
  readonly text: string;
  /** Cancel is offered: listed, and no cancel of it is under way or unconfirmed. */
  readonly cancellable: boolean;
}

/**
 * The job list: every job the live work list has, then each cancel this
 * phone made whose job it no longer lists, so the outcome stays readable.
 */
export function jobRows(
  jobs: readonly BackgroundJob[],
  cancels: ReadonlyMap<string, JobCancel>,
): JobRow[] {
  const rows: JobRow[] = jobs.map((job) => {
    const cancel = cancels.get(job.id) ?? null;
    // A refusal for a job still running is shown, and Cancel offered again.
    const shown = cancel && cancel.phase !== "refused" ? cancelPresentation(cancel) : null;
    return {
      id: job.id,
      job,
      cancel,
      kind: shown?.kind ?? "running",
      text: shown?.text ?? `Running ${jobLabel(job)}`,
      cancellable: cancel === null || cancel.phase === "refused",
    };
  });
  const listed = new Set(jobs.map((job) => job.id));
  for (const [id, cancel] of cancels) {
    if (listed.has(id)) continue;
    rows.push({ id, job: null, cancel, ...cancelPresentation(cancel), cancellable: false });
  }
  return rows;
}
