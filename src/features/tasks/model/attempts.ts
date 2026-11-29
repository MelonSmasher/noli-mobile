import type {
  TaskAttemptHistory,
  TaskAttemptPage,
  TaskAttemptRole,
  TaskDispatchState,
  TaskHandoffDelivery,
  TaskSagaPhase,
} from "@melonsmasher/noli-contracts";

import type { UiErrorLike } from "../../../data";
import type { Status } from "./wording";

/** One machine's view of an attempt; the same attempt id can't repeat on a server. */
export interface MachineAttempt {
  readonly machineId: string;
  readonly serverId: string;
  readonly history: TaskAttemptHistory;
}

export function attemptKey(row: MachineAttempt): string {
  return JSON.stringify([row.serverId, row.history.attempt.association.attempt_id]);
}

export const ROLE_LABEL: Readonly<Record<TaskAttemptRole, string>> = {
  writer: "Writer",
  reviewer: "Reviewer",
  researcher: "Researcher",
};

/** Creation steps, in order (`TaskSagaPhase`). */
export const PHASE_LABEL: Readonly<Record<TaskSagaPhase, string>> = {
  reserved: "Reserving",
  branch: "Creating the branch",
  worktree: "Creating the worktree",
  thread: "Creating the thread",
  seed: "Seeding the thread",
  watcher: "Installing the watcher",
  active: "Running",
  compensating: "Removing unused resources",
  compensated: "Removed unused resources",
};

/**
 * The attempt's one status (desktop `admissionLabel`, tensed): its glyph and
 * plain words for where it is.
 */
export function attemptStatus(history: TaskAttemptHistory): Status {
  const { attempt, admission } = history;
  if (attempt.phase === "compensated")
    return { kind: "stopped", label: "Removed unused resources" };
  // A blocked or interrupted attempt waits for someone to recover it, whatever
  // its admission or creation step says (as desktop does).
  if (attempt.blocked_reason) {
    return { kind: "waiting", label: `Needs recovery: ${attempt.blocked_reason}` };
  }
  if (attempt.phase === "compensating")
    return { kind: "running", label: "Removing unused resources" };
  switch (admission.state) {
    case "reserved":
      return attempt.phase === "active"
        ? { kind: "waiting", label: "Waiting to resume" }
        : { kind: "running", label: PHASE_LABEL[attempt.phase] };
    case "active":
      return { kind: "running", label: "Running" };
    case "stopping":
      return { kind: "running", label: "Stopping" };
    case "recovery_required":
      return { kind: "waiting", label: "Needs recovery: resume it or remove what it made" };
    case "stopped":
      return { kind: "stopped", label: "Stopped" };
    case "released":
      return { kind: "done", label: "Finished" };
  }
}

export function canStop(history: TaskAttemptHistory): boolean {
  return ["active", "stopping", "recovery_required"].includes(history.admission.state);
}

export function canResume(history: TaskAttemptHistory): boolean {
  return (
    history.admission.state === "reserved" &&
    !["compensating", "compensated"].includes(history.attempt.phase)
  );
}

/** `tasks.compensate` applies until the attempt is active or fully removed. */
export function canCompensate(history: TaskAttemptHistory): boolean {
  return !["active", "compensated"].includes(history.attempt.phase);
}

/** Stopped attempts never restart; Continue starts a new, linked attempt. */
export function canContinue(history: TaskAttemptHistory): boolean {
  return history.admission.state === "stopped";
}

export function holdsWriter(history: TaskAttemptHistory): boolean {
  return (
    history.admission.role === "writer" &&
    !["stopped", "released"].includes(history.admission.state)
  );
}

export type AttemptAction = "stop" | "resume" | "compensate" | "continue";

/** The lifecycle actions offered for an attempt, desktop's guards (`task-attempts.ts:30-37`). */
export function attemptActions(history: TaskAttemptHistory): readonly AttemptAction[] {
  const actions: AttemptAction[] = [];
  if (canStop(history)) actions.push("stop");
  if (canResume(history)) actions.push("resume");
  if (canCompensate(history)) actions.push("compensate");
  if (canContinue(history)) actions.push("continue");
  return actions;
}

/** "Remove unused attempt" before removal starts, "Finish removing" once it has. */
export function compensateLabel(history: TaskAttemptHistory): string {
  return history.attempt.phase === "compensating" ? "Finish removing" : "Remove unused attempt";
}

/** Merge a page into rows: newest first, a newer admission revision wins. */
export function mergeAttemptPage(
  rows: readonly MachineAttempt[],
  machineId: string,
  serverId: string,
  page: TaskAttemptPage,
  append: boolean,
): MachineAttempt[] {
  const byKey = new Map(
    rows
      .filter((row) => append || row.machineId !== machineId)
      .map((row) => [attemptKey(row), row]),
  );
  for (const history of page.attempts) {
    const row = { machineId, serverId, history };
    const prior = byKey.get(attemptKey(row));
    if (!prior || history.admission.revision >= prior.history.admission.revision) {
      byKey.set(attemptKey(row), row);
    }
  }
  return [...byKey.values()].sort(
    (left, right) =>
      right.history.attempt.created_ms - left.history.attempt.created_ms ||
      attemptKey(left).localeCompare(attemptKey(right)),
  );
}

/** Where a machine's next older page of attempts starts, and the account its reads use. */
export interface AttemptCursor {
  readonly serverId: string;
  readonly account: string;
  readonly before: string;
}

/** One machine's answer to an older-page read: its page, or why it failed. */
export interface OlderAnswer {
  readonly machineId: string;
  readonly cursor: AttemptCursor;
  readonly page: TaskAttemptPage | null;
  readonly error: UiErrorLike | null;
}

/**
 * Applies older-page answers. A failed read keeps the machine's cursor, so
 * its unread page can be asked for again, and records the error; a page
 * replaces the cursor with its own (or ends it) and clears the machine's error.
 */
export function applyOlderPages(
  state: {
    readonly rows: readonly MachineAttempt[];
    readonly cursors: ReadonlyMap<string, AttemptCursor>;
    readonly errors: ReadonlyMap<string, UiErrorLike>;
  },
  answers: readonly OlderAnswer[],
): {
  rows: MachineAttempt[];
  cursors: Map<string, AttemptCursor>;
  errors: Map<string, UiErrorLike>;
} {
  let rows = [...state.rows];
  const cursors = new Map(state.cursors);
  const errors = new Map(state.errors);
  for (const answer of answers) {
    if (!answer.page) {
      if (answer.error) errors.set(answer.machineId, answer.error);
      continue;
    }
    rows = mergeAttemptPage(rows, answer.machineId, answer.cursor.serverId, answer.page, true);
    errors.delete(answer.machineId);
    if (answer.page.next)
      cursors.set(answer.machineId, { ...answer.cursor, before: answer.page.next });
    else cursors.delete(answer.machineId);
  }
  return { rows, cursors, errors };
}

/** Handoffs into this attempt whose source machine hasn't recorded the link yet. */
export function pendingHandoffs(history: TaskAttemptHistory): TaskHandoffDelivery[] {
  return history.handoffs.filter(
    (delivery) =>
      !delivery.peer_recorded &&
      delivery.handoff.destination.association.attempt_id ===
        history.attempt.association.attempt_id,
  );
}

/** Dispatcher item states: glyph and words. Readiness shows as waiting with its reason. */
export const DISPATCH_STATUS: Readonly<Record<TaskDispatchState, Status>> = {
  ineligible: { kind: "stopped", label: "Not eligible" },
  eligible: { kind: "waiting", label: "Waiting to start" },
  waiting_for_dependency: { kind: "waiting", label: "Waiting for a dependency" },
  waiting_for_capacity: { kind: "waiting", label: "Waiting for capacity" },
  waiting_for_budget: { kind: "waiting", label: "Waiting for budget" },
  admitting: { kind: "running", label: "Starting" },
  running: { kind: "running", label: "Running" },
  waiting_for_review: { kind: "waiting", label: "Waiting for review" },
  waiting_for_ci: { kind: "waiting", label: "Waiting for CI" },
  waiting_for_input: { kind: "waiting", label: "Waiting for input" },
  ready_to_merge: { kind: "waiting", label: "Ready to merge" },
  retryable_error: { kind: "failed", label: "Failed, will retry" },
  reconciliation_required: { kind: "unknown", label: "Needs reconciling" },
  stopped: { kind: "stopped", label: "Stopped" },
  completed: { kind: "done", label: "Completed" },
};
