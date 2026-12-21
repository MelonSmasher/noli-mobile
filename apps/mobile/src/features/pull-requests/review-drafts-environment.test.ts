import {
  EMPTY_REVIEW_DRAFT,
  pullRequestReviewKey,
  type PendingReviewComment,
} from "@noli/client-runtime/pull-request-review-drafts";
import { describe, expect, it } from "vite-plus/test";

import { countReviewDraftsEnvironment, reviewDraftEnvironment } from "./review-drafts-environment";

const key = (environmentId: string, number: number) =>
  pullRequestReviewKey({ environmentId, projectId: "project", repository: "acme/app", number });

describe("review drafts per environment", () => {
  it("reads a draft's environment from its key, and none from a key that is not one", () => {
    expect(reviewDraftEnvironment(key("environment-a", 1))).toBe("environment-a");
    expect(reviewDraftEnvironment("not json")).toBeUndefined();
    for (const other of [{ environment: "environment-a" }, [], [123]]) {
      expect(reviewDraftEnvironment(JSON.stringify(other))).toBeUndefined();
    }
  });

  it("counts the environment's drafts with something to send, as removing it deletes them", () => {
    const inline: PendingReviewComment = {
      id: "c1",
      headSha: "abc",
      code: "x",
      path: "a.ts",
      position: { kind: "added", newLine: 1 },
      body: "nit",
    };
    const drafts = {
      [key("environment-a", 1)]: { ...EMPTY_REVIEW_DRAFT, summary: "Looks good" },
      [key("environment-a", 2)]: { ...EMPTY_REVIEW_DRAFT, comments: [inline] },
      // Whitespace only: nothing to send.
      [key("environment-a", 3)]: { ...EMPTY_REVIEW_DRAFT, comment: "  \n" },
      [key("environment-a", 4)]: { ...EMPTY_REVIEW_DRAFT, summary: " " },
      // Its id starts as the first one's does.
      [key("environment-a:b", 1)]: { ...EMPTY_REVIEW_DRAFT, comment: "Elsewhere" },
    };
    expect(countReviewDraftsEnvironment(drafts, "environment-a")).toBe(2);
    expect(countReviewDraftsEnvironment(drafts, "environment-a:b")).toBe(1);
    expect(countReviewDraftsEnvironment(drafts, "environment-c")).toBe(0);
  });
});
