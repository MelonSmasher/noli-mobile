import type { ForgeMutationPayload, UiCommand } from "@melonsmasher/noli-contracts";

/**
 * Every command Tasks may send, with how the server treats it
 * (`UiCommand::meta`, noli `crates/noli-ui-api/src/lib.rs:3438-3800`):
 * `read` goes through `data.call` and may be repeated; `mutate` goes through
 * the operation journal (`data.mutate`), is sent once and never queued for an
 * offline machine.
 *
 * Nothing else is reachable from this feature: `TasksClient` refuses any
 * command, request op or payload kind outside these tables.
 */
export const TASKS_COMMANDS = {
  // Browse
  "forge.issues": "read",
  "forge.issue_write_read": "read",
  "forge.boards": "read",
  "forge.reviews": "read",
  "forge.merge_preview": "read",
  "forge.resources": "read",
  // Watch
  "forge.ci": "read",
  "forge.ci_data": "read",
  "forge.ci_actions": "read",
  "tasks.watches": "read",
  "tasks.watch_control": "mutate",
  "tasks.dispatcher": "read",
  "tasks.dispatcher_stop": "mutate",
  "tasks.dispatcher_resume": "mutate",
  // Run
  "tasks.start": "mutate",
  "tasks.resume": "mutate",
  "tasks.compensate": "mutate",
  "tasks.attempt_status": "read",
  "tasks.attempt_history": "read",
  "tasks.attempt_stop": "mutate",
  "tasks.continue": "mutate",
  "tasks.handoff": "mutate",
  "tasks.acceptance_observe": "mutate",
  "task.progress": "read",
  "projects.branches": "read",
  "settings.get": "read",
  // Approvals: the op decides (see `approvalOpEffect`).
  "forge.approvals": "read",
  // Only `cache_context`, the acting account a repository is bound to.
  forge: "read",
} as const satisfies Partial<Record<UiCommand["command"], "read" | "mutate">>;

export type TasksCommandName = keyof typeof TASKS_COMMANDS;
export type TasksCommand = Extract<UiCommand, { command: TasksCommandName }>;

/**
 * Desktop-only: accounts and login,
 * grants and proxy routes, issue drafts, admin mutation journal, schedules,
 * watch allowlists, the coordinator, releases and their assets. Listed so a
 * test can prove none of them is in `TASKS_COMMANDS`.
 */
export const DESKTOP_ONLY_COMMANDS = [
  "forge.login",
  "forge.proxy",
  "forge.mutations",
  "forge.issue_drafts",
  "forge.releases",
  "forge.release_assets",
  "tasks.schedules",
  "tasks.watch_allowlist",
  "tasks.coordination",
] as const satisfies readonly UiCommand["command"][];

/** `forge.ci_data` actions: logs and test reports. Artifact listings and downloads stay on desktop. */
export const CI_DATA_ACTIONS = ["log", "reports", "junit"] as const;

/** `forge.approvals` ops Tasks sends; grants (`list_grants`, `issue_grant`, `revoke_grant`) stay on desktop. */
export const APPROVAL_OPS = {
  read: "read",
  history: "read",
  prepare: "mutate",
  decide: "mutate",
  dispatch: "mutate",
  reconcile: "mutate",
  revoke: "mutate",
} as const;

/** The only `forge` (accounts) op: reading the binding. Login, binding and tokens stay on desktop. */
export const FORGE_ACCOUNT_OPS = ["cache_context"] as const;

/** `task.progress`: status only; the upstream-update policy is set on desktop. */
export const TASK_PROGRESS_TYPES = ["status"] as const;

/**
 * Payload kinds the phone prepares: every forge work write desktop offers.
 * Releases, variables, repository admin, distribution, project and metadata
 * administration and `historical_merge` are never sent
 * (`forge_mutations.rs:22-30`). Creating a review is a workspace Git action
 * on the thread, so it lives with Changes; an attempt links there.
 */
export const PHONE_PAYLOAD_KINDS = [
  "issue",
  "board",
  "decompose",
  "review",
  "merge",
  "ci",
] as const satisfies readonly ForgeMutationPayload["kind"][];

export type PhonePayload = Extract<
  ForgeMutationPayload,
  { kind: (typeof PHONE_PAYLOAD_KINDS)[number] }
>;

/** Issue actions the phone offers (`ForgeIssueMutation`, desktop `IssueAction`). */
export const PHONE_ISSUE_ACTIONS = [
  "create",
  "edit",
  "comment",
  "edit_own_comment",
  "add_labels",
  "remove_label",
  "assignees",
  "milestone",
  "add_sub_issue",
  "state",
] as const;

/** Review actions the phone offers (`ForgeReviewAction`, desktop `ForgeReview`). */
export const PHONE_REVIEW_ACTIONS = [
  "update",
  "set_draft",
  "set_reviewers",
  "reply",
  "set_resolved",
  "github_review",
  "gitlab_approval",
] as const;

/** CI actions the phone offers (`ForgeCiAction`, desktop `ciControls` and trigger). */
export const PHONE_CI_ACTIONS = [
  "trigger_workflow",
  "trigger_pipeline",
  "cancel_run",
  "cancel_job",
  "retry_run",
  "retry_job",
  "play_job",
  "approve_environment",
] as const;

export class TasksCommandRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "TasksCommandRefused";
  }
}

function includes<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

/** Why a payload can't be sent from the phone, or null when it can. */
export function payloadRefusal(payload: ForgeMutationPayload): string | null {
  if (!includes(PHONE_PAYLOAD_KINDS, payload.kind)) {
    return `${payload.kind} writes are prepared on desktop.`;
  }
  if (payload.kind === "issue" && !includes(PHONE_ISSUE_ACTIONS, payload.mutation.action)) {
    return `Issue ${payload.mutation.action} is prepared on desktop.`;
  }
  if (payload.kind === "review" && !includes(PHONE_REVIEW_ACTIONS, payload.action.action)) {
    return `Review ${payload.action.action} is prepared on desktop.`;
  }
  if (payload.kind === "ci" && !includes(PHONE_CI_ACTIONS, payload.action.action)) {
    return `CI ${payload.action.action} is prepared on desktop.`;
  }
  if (
    payload.kind === "ci" &&
    payload.action.action === "trigger_pipeline" &&
    payload.action.trigger?.kind === "private_token"
  ) {
    return "Private trigger tokens are selected on desktop.";
  }
  return null;
}

/** A payload this phone prepares (and so holds to its own tier table). */
export function isPhonePayload(
  payload: ForgeMutationPayload | { readonly kind: "historical_merge" },
): payload is PhonePayload {
  return payload.kind !== "historical_merge" && payloadRefusal(payload) === null;
}

/**
 * How `command` is sent, or a refusal for anything outside the tables above.
 * The single gate every Tasks request passes through.
 */
export function commandEffect(command: UiCommand): "read" | "mutate" {
  const name = command.command;
  if (!Object.hasOwn(TASKS_COMMANDS, name)) {
    throw new TasksCommandRefused(`${name} isn't available from the phone.`);
  }
  switch (command.command) {
    case "forge": {
      if (!includes(FORGE_ACCOUNT_OPS, command.request.op)) {
        throw new TasksCommandRefused("Forge accounts are managed on desktop.");
      }
      return "read";
    }
    case "task.progress": {
      if (!includes(TASK_PROGRESS_TYPES, command.request.type)) {
        throw new TasksCommandRefused("Upstream update policy is set on desktop.");
      }
      return "read";
    }
    case "forge.ci_data": {
      if (!includes(CI_DATA_ACTIONS, command.request.action.type)) {
        throw new TasksCommandRefused("CI artifacts are downloaded on desktop.");
      }
      return "read";
    }
    case "forge.approvals": {
      const op = command.request.op;
      if (!Object.hasOwn(APPROVAL_OPS, op)) {
        throw new TasksCommandRefused("Write grants are managed on desktop.");
      }
      if (command.subject.kind === "remote") {
        throw new TasksCommandRefused("Remote proxy approvals are answered on desktop.");
      }
      if (command.request.op === "prepare") {
        const refusal = payloadRefusal(command.request.proposal.payload);
        if (refusal) throw new TasksCommandRefused(refusal);
      }
      return APPROVAL_OPS[op as keyof typeof APPROVAL_OPS];
    }
    default:
      return TASKS_COMMANDS[name as TasksCommandName];
  }
}
