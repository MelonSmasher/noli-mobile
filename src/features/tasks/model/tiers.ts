import type {
  ForgeApprovalTier,
  ForgeWriteClass,
  ForgeMutationIdentity,
} from "@melonsmasher/noli-contracts";

import { isPhonePayload, type PhonePayload } from "./commands";
/**
 * The server's write class for a payload the phone prepares, transcribed
 * from `ForgeWriteClass::of` (noli `crates/noli-ui-api/src/forge_approvals.rs:60-110`).
 * The server computes the binding's tier itself; the phone uses this only
 * to never show or accept a weaker one (`effectiveTier`).
 */
export function writeClassOf(payload: PhonePayload): ForgeWriteClass {
  switch (payload.kind) {
    case "board":
      return "fields";
    case "decompose":
      return "create_issue";
    case "merge":
      return "merge";
    case "review": {
      const action = payload.action;
      if (action.action === "lifecycle" && action.change.action === "delete") return "delete";
      if (
        action.action === "comment" &&
        ["delete", "delete_draft_review", "delete_draft_note"].includes(action.change.action)
      ) {
        return "delete";
      }
      return "review";
    }
    case "issue": {
      const mutation = payload.mutation;
      switch (mutation.action) {
        case "create":
          return "create_issue";
        case "comment":
        case "edit_own_comment":
          return "comment";
        case "add_labels":
        case "remove_label":
          return "labels";
        case "assignees":
          return "assignees";
        case "state":
        case "close":
          return "close";
        case "delete_own_comment":
        case "delete_own_attachment":
          return "delete";
        case "gitlab": {
          const gitlab = mutation.mutation;
          if (gitlab.action === "create") return "create_issue";
          if (gitlab.action === "delete_incident") return "delete";
          if (
            gitlab.action === "time_tracking" &&
            (gitlab.change.action === "reset_estimate" || gitlab.change.action === "reset_spent")
          ) {
            return "delete";
          }
          return "fields";
        }
        case "lifecycle":
          return mutation.operation.action === "delete" || mutation.operation.action === "transfer"
            ? "delete"
            : "fields";
        default:
          return "fields";
      }
    }
    case "ci": {
      const action = payload.action;
      switch (action.action) {
        case "trigger_workflow":
        case "trigger_pipeline":
        case "play_schedule":
          return "ci_trigger";
        case "cancel_run":
        case "cancel_job":
        case "force_cancel_run":
        case "force_cancel_job":
          return "ci_cancel";
        case "retry_run":
        case "retry_job":
        case "retry_run_debug":
        case "retry_job_debug":
          return "ci_retry";
        case "set_workflow_enabled":
          return action.enabled ? "ci_trigger" : "ci_cancel";
        case "play_job":
          return "manual_job";
        case "approve_environment":
          return "deployment_approval";
        case "delete_run":
        case "delete_cache":
          return "delete";
      }
    }
  }
}

/** `ForgeWriteClass::tier`, the same file. */
export const CLASS_TIER: Readonly<Record<ForgeWriteClass, ForgeApprovalTier>> = {
  comment: "low_impact",
  labels: "low_impact",
  assignees: "low_impact",
  manual_job: "highest",
  deployment_approval: "highest",
  variables: "highest",
  delete: "destructive",
  merge: "destructive",
  ci_cancel: "destructive",
  repository_admin: "destructive",
  fields: "operation",
  create_issue: "operation",
  create_review: "operation",
  review: "operation",
  close: "operation",
  release: "operation",
  tag: "operation",
  ci: "operation",
  ci_trigger: "operation",
  ci_retry: "operation",
};

const RANK: Readonly<Record<ForgeApprovalTier, number>> = {
  low_impact: 0,
  operation: 1,
  highest: 2,
  destructive: 3,
};

/** The tier the phone holds a payload to. */
export function payloadTier(payload: PhonePayload): ForgeApprovalTier {
  return CLASS_TIER[writeClassOf(payload)];
}

/**
 * The stricter of the server's binding tier and the payload's own: the phone
 * never relaxes a tier, so a binding that claims less than its payload's
 * class still needs that class's confirmation. Payloads the phone doesn't
 * prepare (an agent's release, say) keep the server's tier; a historical
 * merge is a merge.
 */
export function effectiveTier(
  bound: ForgeApprovalTier,
  payload: ForgeMutationIdentity["payload"],
): ForgeApprovalTier {
  if (payload.kind === "historical_merge") return "destructive";
  if (!isPhonePayload(payload)) return bound;
  const own = payloadTier(payload);
  return RANK[own] > RANK[bound] ? own : bound;
}
