import type {
  ForgeCiAction,
  ForgeCiAvailability,
  ForgeCiCheck,
  ForgeCiJob,
  ForgeCiObservation,
  ForgeCiRequirement,
  ForgeCiRun,
  ForgeFreshness,
  WatchState,
} from "@melonsmasher/noli-contracts";

import type { Status } from "./wording";

/** `forge.ci` takes an exact commit: 40 (SHA-1) or 64 (SHA-256) hex digits (`forge_ci.rs:62-65`). */
export function isExactSha(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

/** The log window the server serves at most (`transport/download.rs:12`). */
export const CI_LOG_WINDOW = 256 * 1024;

/** Shown above every CI log and report (`ci_data.rs:7`). */
export const CI_DISCLAIMER = "Content is untrusted and only best-effort redacted.";

/**
 * The commit and ref a new pipeline or workflow starts on: always the
 * commit the screen was opened for (a review's head, not a merged-result
 * pipeline's synthetic commit), so a commit with no runs can start its
 * first one. The ref comes from the link, or from a run of that same commit.
 */
export function ciTriggerTarget(
  sha: string,
  ref: string | null,
  run: ForgeCiRun | null,
): { readonly sha: string; readonly gitRef: string | null } {
  return { sha, gitRef: ref ?? (run && run.sha === sha ? run.git_ref : null) };
}

/**
 * What CI evidence a commit has: runs, only checks or statuses (no run the
 * forge reports as a pipeline or workflow), or none at all.
 */
export function ciEvidence(
  observation: ForgeCiObservation,
  runs: number,
): "runs" | "checks" | "none" {
  if (runs > 0) return "runs";
  return observation.checks.length || observation.suites.length ? "checks" : "none";
}

/**
 * Whether `check` is the evidence `required` names: the same name, and the
 * same app and kind when the requirement names them (the server's and desktop
 * explorer's predicate). A same-name status from another app is not it.
 */
export function requirementMet(required: ForgeCiRequirement, check: ForgeCiCheck): boolean {
  return (
    check.name === required.name &&
    (required.app_id == null || required.app_id === check.app_id) &&
    (required.kind == null || required.kind === check.kind)
  );
}

/** A run or job's native status and conclusion as one glyph and plain words. */
export function ciStatus(status: string, conclusion?: string | null): Status {
  const value = conclusion || status;
  switch (value) {
    case "success":
    case "passed":
      return { kind: "done", label: "Passed" };
    case "failure":
    case "failed":
    case "error":
    case "timed_out":
      return { kind: "failed", label: value === "timed_out" ? "Timed out" : "Failed" };
    case "startup_failure":
      return { kind: "failed", label: "Couldn't start" };
    case "canceled":
    case "cancelled":
      return { kind: "stopped", label: "Cancelled" };
    case "skipped":
    case "neutral":
      return { kind: "stopped", label: "Skipped" };
    case "manual":
      return { kind: "waiting", label: "Waiting for a manual start" };
    case "action_required":
      return { kind: "waiting", label: "Waiting for approval" };
    case "waiting_for_resource":
      return { kind: "waiting", label: "Waiting for a runner" };
    case "queued":
    case "pending":
    case "created":
    case "waiting":
    case "scheduled":
    case "requested":
    case "preparing":
      return { kind: "waiting", label: "Queued" };
    case "in_progress":
    case "running":
      return { kind: "running", label: "Running" };
  }
  return { kind: "unknown", label: value ? value.replaceAll("_", " ") : "Unknown" };
}

export function ciDataAvailability(value: ForgeCiAvailability): string | null {
  switch (value) {
    case "available":
      return null;
    case "in_progress":
      return "Still running: the log may be incomplete.";
    case "expired":
      return "The provider no longer keeps this log.";
    case "deleted":
      return "Deleted at the provider.";
    case "range_unavailable":
      return "This part of the log isn't available.";
    case "unsupported":
      return "This provider doesn't expose it.";
    case "missing":
      return "Missing. That doesn't mean it passed.";
  }
}

export interface CiControl {
  readonly label: string;
  readonly action: ForgeCiAction;
}

const ACTIVE = [
  "queued",
  "in_progress",
  "waiting",
  "pending",
  "running",
  "created",
  "preparing",
  "scheduled",
  "manual",
  "waiting_for_resource",
];

/**
 * The CI writes desktop offers for a fresh, latest run or a job of it
 * (`forge-ci-actions.ts`): retry, cancel (destructive) and manual play
 * (highest). Nothing for stale data, an older attempt or a retried job.
 */
export function ciControls(
  run: ForgeCiRun | undefined,
  job: ForgeCiJob | undefined,
  freshness: ForgeFreshness,
): CiControl[] {
  if (!run || freshness.state !== "fresh" || run.attempt !== run.latest_attempt || job?.retried) {
    return [];
  }
  const github = run.handle.repository.provider === "github";
  if (job) {
    if (github) {
      return job.status === "completed"
        ? [{ label: "Retry job", action: { action: "retry_job", run, job } }]
        : [];
    }
    if (job.status === "manual") {
      return [{ label: "Start manual job", action: { action: "play_job", run, job } }];
    }
    if (["failed", "canceled", "success"].includes(job.status)) {
      return [{ label: "Retry job", action: { action: "retry_job", run, job } }];
    }
    if (
      ["created", "pending", "running", "preparing", "waiting_for_resource", "scheduled"].includes(
        job.status,
      )
    ) {
      return [{ label: "Cancel job", action: { action: "cancel_job", run, job } }];
    }
    return [];
  }
  if (github && run.status === "completed") {
    const controls: CiControl[] = [
      { label: "Retry run", action: { action: "retry_run", run, failed_only: false } },
    ];
    if (["failure", "cancelled", "timed_out"].includes(run.conclusion ?? "")) {
      controls.unshift({
        label: "Retry failed jobs",
        action: { action: "retry_run", run, failed_only: true },
      });
    }
    return controls;
  }
  return ACTIVE.includes(run.status)
    ? [
        {
          label: github ? "Cancel run" : "Cancel pipeline",
          action: { action: "cancel_run", run },
        },
      ]
    : [];
}

/**
 * CI output as inert text: ANSI escape sequences (colour and every other CSI,
 * OSC and single-character escape) are removed, the remaining C0/C1 control
 * characters except tab and newline become visible `\uXXXX` codes, and
 * carriage returns end lines. Nothing in it is ever interpreted as markup.
 */
export function inertLog(text: string): string {
  return (
    text
      // OSC … BEL/ST, then CSI and other escape sequences.
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\u009b[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\u001b[@-Z\\-_]/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(
        /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
        (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
      )
  );
}

/** Watch states (`WatchState`) as one glyph and plain words. */
export const WATCH_STATUS: Readonly<Record<WatchState, Status>> = {
  active: { kind: "running", label: "Watching" },
  validating: { kind: "running", label: "Checking" },
  paused: { kind: "stopped", label: "Paused" },
  offline: { kind: "unknown", label: "Offline" },
  failed: { kind: "failed", label: "Failed" },
  cancelled: { kind: "stopped", label: "Stopped" },
  terminal: { kind: "done", label: "Finished" },
};

/** Which watch controls apply in a state. */
export function watchControls(state: WatchState): readonly ("pause" | "resume" | "stop")[] {
  switch (state) {
    case "active":
    case "validating":
    case "offline":
      return ["pause", "stop"];
    case "paused":
    case "failed":
      return ["resume", "stop"];
    case "cancelled":
    case "terminal":
      return [];
  }
}
