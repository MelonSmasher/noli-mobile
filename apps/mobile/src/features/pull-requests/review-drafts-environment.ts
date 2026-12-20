import type { ReviewDraft } from "@noli/client-runtime/pull-request-review-drafts";

/** A review draft's environment: the first part of its key (`pullRequestReviewKey`). */
export function reviewDraftEnvironment(key: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) && typeof parts[0] === "string" ? parts[0] : undefined;
  } catch {
    return undefined;
  }
}

/** A summary, a comment or an inline comment: something the review would send. */
export const reviewDraftHasContent = (draft: ReviewDraft): boolean =>
  draft.summary.trim().length > 0 || draft.comment.trim().length > 0 || draft.comments.length > 0;

/** The environment's review drafts with something to send: what removing it deletes unsent. */
export function countReviewDraftsEnvironment(
  drafts: Readonly<Record<string, ReviewDraft>>,
  environmentId: string,
): number {
  return Object.entries(drafts).filter(
    ([key, draft]) => reviewDraftEnvironment(key) === environmentId && reviewDraftHasContent(draft),
  ).length;
}
