import type {
  ForgeBoardItem,
  ForgeBoardList,
  ForgeCiAction,
  ForgeDecompositionItem,
  ForgeIssue,
  ForgeIssueCommentObservation,
  ForgeIssueMutation,
  ForgeIssueWriteSnapshot,
  ForgeMergeAction,
  ForgeMergePreview,
  ForgeMutationPrecondition,
  ForgeProjectField,
  ForgeProjectValue,
  ForgeRepositoryRef,
  ForgeResourceHandle,
  ForgeReviewAction,
  ForgeReviewDetail,
  ForgeWriteProposal,
  RepositoryIdentity,
} from "@melonsmasher/noli-contracts";
import { sameValue } from "./equal";

/** Issue values compare as a sorted, trimmed, unique set (desktop `sortedIssueValues`). */
export function sortedValues(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

/** The write snapshot desktop builds from a listed issue (`issueDraftSnapshot`). */
export function issueSnapshot(issue: ForgeIssue): ForgeIssueWriteSnapshot {
  const github = issue.handle.repository.provider === "github";
  return {
    title: issue.title,
    body: issue.body ?? "",
    labels: sortedValues(issue.labels),
    assignees: sortedValues(issue.assignees.map((user) => (github ? user.login : user.id))),
    milestone: issue.milestone?.id ?? null,
    updated_at: new Date(issue.updated_ms).toISOString(),
    closed: issue.state === "closed",
  };
}

/** The repository handle a new issue is created on: known native ids, never a parsed URL. */
export function repositoryTarget(
  identity: RepositoryIdentity,
  account: string,
): ForgeResourceHandle {
  if (!identity.origin || !identity.stable || !identity.web_url) {
    throw new Error("Connect this repository to its forge on desktop before creating an issue.");
  }
  const repository = identity.stable;
  return {
    origin: identity.origin,
    account,
    repository,
    kind: "repository",
    web_url: identity.web_url,
    resource:
      repository.provider === "github"
        ? {
            type: "github",
            id: repository.repository_id,
            node_id: repository.node_id,
            number: null,
          }
        : { type: "gitlab", id: repository.project_id, number: null },
  };
}

/** The comments `userId` wrote, from `forge.issue_write_read` with `comments: true`; none without an identity. */
export function ownComments(
  comments: readonly ForgeIssueCommentObservation[],
  userId: string | null,
): ForgeIssueCommentObservation[] {
  return userId === null ? [] : comments.filter((comment) => comment.author_id === userId);
}

/** `edit_own_comment` pinned to the comment's body and timestamp as read. */
export function editOwnComment(
  comment: ForgeIssueCommentObservation,
  body: string,
): ForgeIssueMutation {
  if (!body.trim()) throw new Error("A comment can't be empty.");
  return {
    action: "edit_own_comment",
    comment: comment.handle,
    body,
    expected_body: comment.body,
    expected_updated_at: comment.updated_at,
  };
}

/**
 * An issue write with the precondition desktop sends (`issueProposal`):
 * create needs nothing, labels and assignees pin the current set, every
 * other edit pins `updated_at` from a fresh `forge.issue_write_read`.
 */
export function issueProposal(
  target: ForgeResourceHandle,
  mutation: ForgeIssueMutation,
  current: ForgeIssueWriteSnapshot | null,
): ForgeWriteProposal {
  let precondition: ForgeMutationPrecondition;
  if (mutation.action === "create") precondition = { kind: "create" };
  else {
    if (!current) throw new Error("Read the current issue before requesting approval.");
    if (mutation.action === "add_labels" || mutation.action === "remove_label") {
      precondition = { kind: "labels", values: current.labels };
    } else if (mutation.action === "assignees") {
      precondition = { kind: "assignees", values: current.assignees };
    } else precondition = { kind: "updated_at", value: current.updated_at };
  }
  return { target, payload: { kind: "issue", mutation }, precondition };
}

/** Move a board item between lists (GitLab boards), pinned to its `updated_at`. */
export function boardMoveProposal(
  item: ForgeBoardItem,
  boardId: string,
  source: ForgeBoardList,
  target: ForgeBoardList,
): ForgeWriteProposal {
  if (source.id === target.id) throw new Error("Choose a different list.");
  return {
    target: item.handle,
    payload: { kind: "board", mutation: { action: "move", board_id: boardId, source, target } },
    precondition: { kind: "updated_at", value: item.updated_at },
  };
}

/** A typed project field value from what was picked or typed (desktop `projectFieldValue`); null clears it. */
export function projectFieldValue(
  field: ForgeProjectField,
  text: string | null,
): ForgeProjectValue | null {
  if (text === null) return null;
  switch (field.kind.type) {
    case "single_select":
      if (!field.kind.options.some((option) => option.id === text))
        throw new Error("Choose one of the options.");
      return { type: "single_select", value: text };
    case "iteration":
      if (!field.kind.iterations.some((option) => option.id === text))
        throw new Error("Choose one of the iterations.");
      return { type: "iteration", value: text };
    case "number":
      if (
        !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) ||
        !Number.isFinite(Number(text))
      ) {
        throw new Error("Enter a finite number.");
      }
      return { type: "number", value: text };
    case "date": {
      const date = new Date(`${text}T00:00:00.000Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== text
      ) {
        throw new Error("Enter a date as YYYY-MM-DD.");
      }
      return { type: "date", value: text };
    }
    case "text":
      if (new TextEncoder().encode(text).length > 1024 || text.includes("\0")) {
        throw new Error("Text is limited to 1,024 bytes.");
      }
      return { type: "text", value: text };
  }
}

/** Set a GitHub project field on a board item, pinned to its `updated_at` and current value. */
export function boardFieldProposal(
  item: ForgeBoardItem,
  projectId: string,
  field: ForgeProjectField,
  value: ForgeProjectValue | null,
): ForgeWriteProposal {
  const expected = item.fields.find((entry) => entry.field_id === field.id)?.value ?? null;
  return {
    target: item.handle,
    payload: {
      kind: "board",
      mutation: { action: "project_field", project_id: projectId, field, expected, value },
    },
    precondition: { kind: "updated_at", value: item.updated_at },
  };
}

/** The most items one decomposition creates (`forge_write_tools.rs:77-92`). */
export const DECOMPOSE_LIMIT = 20;

/** Split an issue into up to 20 new issues, each with a title. */
export function decomposeProposal(
  parent: ForgeResourceHandle,
  items: readonly Omit<ForgeDecompositionItem, "item_id">[],
  current: ForgeIssueWriteSnapshot,
  newId: () => string,
): ForgeWriteProposal {
  const kept = items
    .map((item) => ({ title: item.title.trim(), body: item.body }))
    .filter((item) => item.title);
  if (!kept.length) throw new Error("Add at least one issue with a title.");
  if (kept.length > DECOMPOSE_LIMIT) {
    throw new Error(`One decomposition creates at most ${DECOMPOSE_LIMIT} issues.`);
  }
  return {
    target: parent,
    payload: {
      kind: "decompose",
      batch: { items: kept.map((item) => ({ ...item, item_id: newId() })) },
    },
    precondition: { kind: "updated_at", value: current.updated_at },
  };
}

/** A review write pinned to the revision just read (desktop `reviewProposal`). */
export function reviewProposal(
  detail: ForgeReviewDetail,
  action: ForgeReviewAction,
): ForgeWriteProposal {
  return {
    target: detail.handle,
    payload: { kind: "review", action },
    precondition: {
      kind: "review",
      head_sha: detail.revision.head_sha,
      base_sha: detail.revision.base_sha,
      updated_at: detail.revision.updated_at,
    },
  };
}

/** GitHub logins or GitLab user ids, 1 to 15 (desktop `reviewerIdentities`). */
export function reviewerIdentities(input: string, github: boolean): string[] {
  const values = [...new Set(input.split(/[\s,]+/).filter(Boolean))].sort();
  if (!values.length || values.length > 15) throw new Error("Choose between 1 and 15 reviewers.");
  if (
    values.some((value) =>
      github ? !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(value) : !/^[1-9][0-9]*$/.test(value),
    )
  ) {
    throw new Error(github ? "Use GitHub logins." : "Use GitLab user ids.");
  }
  return values;
}

function sameReviewTarget(a: ForgeResourceHandle, b: ForgeResourceHandle): boolean {
  return (
    a.origin === b.origin &&
    a.account === b.account &&
    a.kind === "review" &&
    b.kind === "review" &&
    sameValue(a.repository, b.repository) &&
    sameValue(a.resource, b.resource)
  );
}

/**
 * A merge prepared only from a fresh exact-revision preview of the same
 * action, with every protection evidenced (desktop `mergeProposal`). The
 * preview itself never authorizes anything (`forge_merge.rs:71-74`); the
 * server checks the `ExactMerge` snapshot again when it sends.
 */
export function mergeProposal(
  preview: ForgeMergePreview,
  target: ForgeResourceHandle,
  action: ForgeMergeAction,
): ForgeWriteProposal {
  const snapshot = preview.snapshot;
  if (
    preview.blockers.length ||
    !snapshot.requirements.complete ||
    !sameReviewTarget(preview.target, target) ||
    preview.actor.id !== snapshot.actor_id ||
    !snapshot.protection_digest ||
    !snapshot.approval_digest ||
    !snapshot.ci_digest ||
    snapshot.revision.head_sha !== action.head_sha ||
    snapshot.revision.target_ref !== action.target_ref ||
    !sameValue(snapshot.action, action)
  ) {
    throw new Error("The merge preview changed. Preview again before requesting approval.");
  }
  return {
    target,
    payload: { kind: "merge", action },
    precondition: { kind: "exact_merge", snapshot },
  };
}

/** A CI write on its run, job or (for a trigger) the repository. */
export function ciProposal(
  action: ForgeCiAction,
  repository: ForgeResourceHandle,
): ForgeWriteProposal {
  const target =
    "job" in action ? action.job.handle : "run" in action ? action.run.handle : repository;
  return { target, payload: { kind: "ci", action }, precondition: { kind: "ci" } };
}

/** Whether `handle` belongs to `repository` under `account`. */
export function inRepository(
  handle: ForgeResourceHandle,
  repository: ForgeRepositoryRef,
  account: string,
): boolean {
  return (
    handle.account === account &&
    handle.origin === repository.origin &&
    sameValue(handle.repository, repository.id)
  );
}
