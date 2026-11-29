import type {
  ForgeApprovalView,
  ForgeMutationIdentity,
  ForgeResourceHandle,
} from "@melonsmasher/noli-contracts";
import { approvalOperationLabel, forgeReferenceText } from "@melonsmasher/noli-presentation/forge";

import type { StatusKind } from "../../../brand/StatusGlyph";
/** A row's status: its glyph and the plain-English, tensed text beside it. */
export interface Status {
  readonly kind: StatusKind;
  readonly label: string;
}

type Payload = ForgeMutationIdentity["payload"];

/** Progressive and past forms of the verbs operation phrases start with. */
const VERBS: Readonly<Record<string, readonly [string, string]>> = {
  add: ["adding", "added"],
  approve: ["approving", "approved"],
  archive: ["archiving", "archived"],
  assign: ["assigning", "assigned"],
  cancel: ["cancelling", "cancelled"],
  change: ["changing", "changed"],
  clear: ["clearing", "cleared"],
  close: ["closing", "closed"],
  comment: ["commenting", "commented"],
  configure: ["configuring", "configured"],
  create: ["creating", "created"],
  delete: ["deleting", "deleted"],
  disable: ["disabling", "disabled"],
  edit: ["editing", "edited"],
  enable: ["enabling", "enabled"],
  link: ["linking", "linked"],
  lock: ["locking", "locked"],
  mark: ["marking", "marked"],
  merge: ["merging", "merged"],
  move: ["moving", "moved"],
  open: ["opening", "opened"],
  pin: ["pinning", "pinned"],
  post: ["posting", "posted"],
  publish: ["publishing", "published"],
  queue: ["queuing", "queued"],
  remove: ["removing", "removed"],
  reopen: ["reopening", "reopened"],
  replace: ["replacing", "replaced"],
  reply: ["replying", "replied"],
  request: ["requesting", "requested"],
  resolve: ["resolving", "resolved"],
  retry: ["retrying", "retried"],
  review: ["reviewing", "reviewed"],
  revoke: ["revoking", "revoked"],
  run: ["running", "ran"],
  set: ["setting", "set"],
  start: ["starting", "started"],
  stop: ["stopping", "stopped"],
  transfer: ["transferring", "transferred"],
  unapprove: ["unapproving", "unapproved"],
  unresolve: ["unresolving", "unresolved"],
  update: ["updating", "updated"],
  upload: ["uploading", "uploaded"],
};

export type Tense = "base" | "progressive" | "past" | "failed" | "skipped";

/**
 * `phrase` (imperative: "Merge MR !15") in a tense: "Merging MR !15",
 * "Merged MR !15", "Couldn't merge MR !15", "Didn't merge MR !15".
 */
export function tensed(phrase: string, tense: Tense): string {
  if (tense === "base") return phrase;
  const space = phrase.indexOf(" ");
  const verb = (space < 0 ? phrase : phrase.slice(0, space)).toLowerCase();
  const rest = space < 0 ? "" : phrase.slice(space);
  const forms = VERBS[verb];
  switch (tense) {
    case "failed":
      return `Couldn't ${verb}${rest}`;
    case "skipped":
      return `Didn't ${verb}${rest}`;
    case "progressive":
      return forms ? capital(forms[0]) + rest : `Sending: ${phrase}`;
    case "past":
      return forms ? capital(forms[1]) + rest : `Sent: ${phrase}`;
  }
}

function capital(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** "MR !15", "issue #12", "pipeline #88". */
export function reference(handle: ForgeResourceHandle): string {
  return forgeReferenceText(handle);
}

/**
 * The imperative phrase for an operation on `target`, the form every tense
 * starts from. Plain text: provider strings are shown, never interpreted.
 */
export function operationPhrase(payload: Payload, target: ForgeResourceHandle): string {
  const on = reference(target);
  switch (payload.kind) {
    case "issue": {
      const mutation = payload.mutation;
      switch (mutation.action) {
        case "create":
          return `Create issue “${mutation.title}”`;
        case "edit":
          return `Edit ${on}`;
        case "comment":
          return `Comment on ${on}`;
        case "edit_own_comment":
          return `Edit a comment on ${on}`;
        case "add_labels":
          return `Add ${mutation.labels.map((label) => `“${label}”`).join(", ")} to ${on}`;
        case "remove_label":
          return `Remove “${mutation.label}” from ${on}`;
        case "assignees":
          return mutation.users.length ? `Assign ${on}` : `Unassign ${on}`;
        case "milestone":
          return mutation.title || mutation.milestone || mutation.number
            ? `Set the milestone of ${on}`
            : `Clear the milestone of ${on}`;
        case "add_sub_issue":
          return `Add ${reference(mutation.child)} to ${on}`;
        case "state":
          return mutation.closed ? `Close ${on}` : `Reopen ${on}`;
        default:
          return `${approvalOperationLabel(payload)} on ${on}`;
      }
    }
    case "board":
      return payload.mutation.action === "move"
        ? `Move ${on} to “${payload.mutation.target.name}”`
        : `Set “${payload.mutation.field.name}” on ${on}`;
    case "decompose": {
      const count = payload.batch.items.length;
      return `Create ${count} ${count === 1 ? "issue" : "issues"} from ${on}`;
    }
    case "review": {
      const action = payload.action;
      switch (action.action) {
        case "update":
          return `Update ${on}`;
        case "set_draft":
          return action.draft ? `Mark ${on} as draft` : `Mark ${on} as ready`;
        case "set_reviewers":
          return `Request reviewers on ${on}`;
        case "reply":
          return `Reply on ${on}`;
        case "set_resolved":
          return action.resolved ? `Resolve a thread on ${on}` : `Unresolve a thread on ${on}`;
        case "github_review":
          return action.event === "approve"
            ? `Approve ${on}`
            : action.event === "request_changes"
              ? `Request changes on ${on}`
              : `Review ${on}`;
        case "gitlab_approval":
          return action.approve ? `Approve ${on}` : `Unapprove ${on}`;
        default:
          return `${approvalOperationLabel(payload)} on ${on}`;
      }
    }
    case "create_review":
      return `Open a ${target.repository.provider === "gitlab" ? "merge request" : "pull request"} from ${payload.head_ref} into ${payload.base_ref}`;
    case "merge":
      return payload.action.mode === "enqueue" ? `Queue ${on} to merge` : `Merge ${on}`;
    case "historical_merge":
      return `Merge ${on}`;
    case "ci": {
      const action = payload.action;
      switch (action.action) {
        case "trigger_workflow":
          return `Start workflow ${action.workflow_id} on ${action.git_ref}`;
        case "trigger_pipeline":
          return `Start a pipeline on ${action.git_ref}`;
        case "cancel_run":
        case "force_cancel_run":
          return `Cancel ${reference(action.run.handle)}`;
        case "cancel_job":
        case "force_cancel_job":
          return `Cancel job ${action.job.name}`;
        case "retry_run":
        case "retry_run_debug":
          return action.failed_only
            ? `Retry the failed jobs of ${reference(action.run.handle)}`
            : `Retry ${reference(action.run.handle)}`;
        case "retry_job":
        case "retry_job_debug":
          return `Retry job ${action.job.name}`;
        case "play_job":
          return `Start manual job ${action.job.name}`;
        case "approve_environment":
          return `Approve the deployment to ${action.environment_id}`;
        case "play_schedule":
          return `Run schedule ${action.schedule.description || action.schedule.id} on ${action.schedule.git_ref}`;
        default:
          return `${approvalOperationLabel(payload)} on ${on}`;
      }
    }
    default:
      return `${approvalOperationLabel(payload)} on ${on}`;
  }
}

/**
 * Where a forge write stands, in one glyph and one tensed phrase: "Merge MR
 * !15" (waiting for approval), "Merging MR !15", "Merged MR !15",
 * "Couldn't merge MR !15", "Didn't merge MR !15", "May have merged MR !15".
 */
export function approvalStatus(view: ForgeApprovalView, now: number): Status {
  const { operation, approval } = view;
  const phrase = operationPhrase(operation.identity.payload, operation.identity.target);
  switch (operation.state) {
    case "acknowledged":
      return { kind: "done", label: tensed(phrase, "past") };
    case "failed":
    case "conflict":
      return { kind: "failed", label: tensed(phrase, "failed") };
    case "unknown":
      return {
        kind: "unknown",
        label: `May have ${tensed(phrase, "past").replace(/^\w/, (c) => c.toLowerCase())}`,
      };
    case "dispatched":
      return { kind: "running", label: tensed(phrase, "progressive") };
    case "prepared":
      break;
  }
  switch (approval.state) {
    case "pending":
      return approval.binding.expires_ms <= now
        ? { kind: "stopped", label: tensed(phrase, "skipped") }
        : { kind: "waiting", label: phrase };
    case "approved":
    case "consumed":
      return { kind: "running", label: tensed(phrase, "progressive") };
    case "denied":
    case "cancelled":
    case "revoked":
      return { kind: "stopped", label: tensed(phrase, "skipped") };
  }
}

/** Why an approval can no longer be answered here, in plain words; null while it can. */
export function staleReason(view: ForgeApprovalView, now: number): string | null {
  const { operation, approval } = view;
  if (approval.binding.operation_id !== operation.identity.operation_id) {
    return "This approval no longer matches its operation.";
  }
  switch (approval.state) {
    case "pending":
      break;
    case "approved":
    case "consumed":
      return "Already approved.";
    case "denied":
      return "Denied.";
    case "cancelled":
      return "Cancelled before anyone answered.";
    case "revoked":
      return "Revoked on another device.";
  }
  if (operation.state !== "prepared") return "Already sent.";
  if (approval.binding.prepared_revision !== operation.revision) {
    return "The operation changed after it was prepared.";
  }
  if (approval.binding.expires_ms <= now) return "Expired before anyone answered.";
  return null;
}

/** Server error codes that make an approval read-only, with what the card says. */
export const STALE_CODES: Readonly<Record<string, string>> = {
  forge_approval_owner_changed:
    "The forge account, its authorization or the owner changed since this was prepared.",
  forge_approval_expired: "Expired before anyone answered.",
  forge_controller_offline: "This phone isn't connected to Noli Mesh, so it can't answer.",
  forge_approval_denied: "Denied.",
  forge_approval_revoked: "Revoked on another device.",
};
