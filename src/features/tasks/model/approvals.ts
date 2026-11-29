import type {
  ForgeApprovalDecision,
  ForgeApprovalInput,
  ForgeApprovalSubject,
  ForgeApprovalTier,
  ForgeApprovalView,
  ServerInfo,
} from "@melonsmasher/noli-contracts";
import {
  approvalExpectedFields,
  approvalPayloadFields,
  approvalSubjectKey,
  approvalText,
  approvalTierLabel,
  repositoryIdentifier,
  resourceIdentifier,
  resourceLabel,
  type ApprovalField,
} from "@melonsmasher/noli-presentation/forge";

import { isPhonePayload } from "./commands";
import { effectiveTier, writeClassOf } from "./tiers";

/** One waiting approval: where it is and what it asks. */
export interface PendingApproval {
  readonly machineId: string;
  readonly subject: ForgeApprovalSubject;
  readonly view: ForgeApprovalView;
  readonly createdMs: number;
}

/**
 * The live forge approvals a server publishes (`ServerInfo.forge_approval_inputs`,
 * every subject: repository and thread), oldest first. Remote proxy
 * subjects are answered on desktop and left out.
 */
export function pendingApprovals(machineId: string, info: ServerInfo | null): PendingApproval[] {
  const inputs: readonly ForgeApprovalInput[] = info?.forge_approval_inputs ?? [];
  return inputs
    .flatMap((input) =>
      input.body.kind === "input" &&
      input.body.state === "live" &&
      input.body.prompt.kind === "forge_approval" &&
      input.subject.kind !== "remote" &&
      input.body.prompt.approval.approval.binding.owner.server_id === info?.server_id
        ? [
            {
              machineId,
              subject: input.subject,
              view: input.body.prompt.approval,
              createdMs: input.created_ms,
            },
          ]
        : [],
    )
    .sort((left, right) => left.createdMs - right.createdMs);
}

/** Whether `subject` concerns `repository` (its repository or a thread of `threads`). */
export function subjectMatches(
  subject: ForgeApprovalSubject,
  repositoryKey: string,
  threads: ReadonlySet<string>,
): boolean {
  if (subject.kind === "thread") return threads.has(subject.thread_id);
  return (
    approvalSubjectKey({ kind: "repository_human", repository: subject.repository }) ===
    repositoryKey
  );
}

/** The tier the phone holds this approval to: the server's, or its payload's when stricter. */
export function approvalTier(view: ForgeApprovalView): ForgeApprovalTier {
  return effectiveTier(view.approval.binding.tier, view.operation.identity.payload);
}

/** One labelled value of the exact operation, as plain text. */
export interface Fact {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

/** Who asked for the write. */
export function requesterText(view: ForgeApprovalView): string {
  const principal = view.approval.binding.owner.principal;
  if (principal.kind === "native") {
    return principal.requester
      ? `Sub-agent ${approvalText(principal.requester)}`
      : "The thread's agent";
  }
  return view.approval.binding.owner.controller ? "A paired phone" : "Noli on a computer";
}

/**
 * Everything the card shows about the operation, from the view the phone
 * just read: acting account, target, class and tier, requester, expiry, the
 * expected state and the exact proposed changes.
 */
export function approvalFacts(view: ForgeApprovalView): {
  readonly facts: Fact[];
  readonly expected: ApprovalField[];
  readonly changes: ApprovalField[];
} {
  const identity = view.operation.identity;
  const binding = view.approval.binding;
  const payload = identity.payload;
  const writeClass = isPhonePayload(payload) ? writeClassOf(payload) : (view.grant_class ?? null);
  const facts: Fact[] = [
    { label: "Acting account", value: approvalText(identity.actor.login) },
    {
      label: "Target",
      value: `${resourceLabel(identity.target)} ${approvalText(resourceIdentifier(identity.target))}, ${repositoryIdentifier(identity.target.repository)}`,
    },
    { label: "Link", value: approvalText(identity.target.web_url), mono: true },
    ...(writeClass ? [{ label: "Write class", value: writeClass.replaceAll("_", " ") }] : []),
    { label: "Approval tier", value: approvalTierLabel[approvalTier(view)] },
    { label: "Requested by", value: requesterText(view) },
    { label: "Expires", value: new Date(binding.expires_ms).toLocaleString() },
  ];
  return {
    facts,
    expected: approvalExpectedFields(identity.precondition),
    changes: approvalPayloadFields(payload, identity.precondition),
  };
}

/**
 * The decision for the view on screen: bound to its operation id and digest.
 * A destructive-tier approval carries the separate confirmation, which only
 * the second step supplies; without it there is no approval to send.
 */
export function decision(
  view: ForgeApprovalView,
  approve: boolean,
  confirmed: boolean,
): { operation_id: string; digest: string; decision: ForgeApprovalDecision } | null {
  const { operation_id, digest } = view.approval.binding;
  if (!approve) return { operation_id, digest, decision: { decision: "deny" } };
  const destructive = approvalTier(view) === "destructive";
  if (destructive && !confirmed) return null;
  return {
    operation_id,
    digest,
    decision: {
      decision: "approve",
      destructive_confirmation: destructive ? { operation_id, digest } : null,
    },
  };
}
