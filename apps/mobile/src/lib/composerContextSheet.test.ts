import { COMPOSER_CONTEXT_KINDS } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { contextSheetShowsKind, issueTrackerName } from "./composerContextSheet";

describe("contextSheetShowsKind", () => {
  it("shows a body for every kind of context this version knows", () => {
    expect(COMPOSER_CONTEXT_KINDS.filter((kind) => !contextSheetShowsKind(kind))).toEqual([]);
  });

  it("leaves any other kind to the notice that this version can't show it", () => {
    expect(contextSheetShowsKind("work-item")).toBe(false);
    expect(contextSheetShowsKind("")).toBe(false);
  });
});

describe("issueTrackerName", () => {
  it("names a git host's tracker after the host", () => {
    expect(issueTrackerName("github")).toBe("GitHub");
    expect(issueTrackerName("gitlab")).toBe("GitLab");
  });

  it("names standalone trackers as the desktop does, and any other by its kind", () => {
    expect(issueTrackerName("linear")).toBe("Linear");
    expect(issueTrackerName("jira")).toBe("Jira");
    expect(issueTrackerName("youtrack")).toBe("youtrack");
  });
});
