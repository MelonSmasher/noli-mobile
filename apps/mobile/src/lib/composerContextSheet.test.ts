import { COMPOSER_CONTEXT_KINDS } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { contextSheetShowsKind, issueTrackerName, issueWebLink } from "./composerContextSheet";

describe("contextSheetShowsKind", () => {
  it("shows a body for every kind of context this version knows", () => {
    expect(COMPOSER_CONTEXT_KINDS.filter((kind) => !contextSheetShowsKind(kind))).toEqual([]);
  });

  it("leaves any other kind to the notice that this version can't show it", () => {
    expect(contextSheetShowsKind("work-item")).toBe(false);
    expect(contextSheetShowsKind("")).toBe(false);
    expect(contextSheetShowsKind("constructor")).toBe(false);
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

  it("never names a tracker after an object's own machinery", () => {
    expect(issueTrackerName("constructor")).toBe("constructor");
    expect(issueTrackerName("tostring")).toBe("tostring");
  });
});

describe("issueWebLink", () => {
  it("keeps a web address with a host", () => {
    expect(issueWebLink("https://github.com/example/noli/issues/42", "github.com")).toEqual({
      url: "https://github.com/example/noli/issues/42",
      host: "github.com",
      elsewhere: false,
    });
    expect(issueWebLink("http://tracker.example/7", "tracker.example")).toEqual({
      url: "http://tracker.example/7",
      host: "tracker.example",
      elsewhere: false,
    });
  });

  it("opens the address as parsed, not as written", () => {
    expect(issueWebLink("https://GitHub.com/example/noli/issues/42 ", "github.com")).toEqual({
      url: "https://github.com/example/noli/issues/42",
      host: "github.com",
      elsewhere: false,
    });
  });

  it("keeps a self-hosted tracker's port, and reads its host without regard to case", () => {
    expect(
      issueWebLink("https://gitlab.example:8443/team/app/-/issues/3", "GitLab.example:8443"),
    ).toEqual({
      url: "https://gitlab.example:8443/team/app/-/issues/3",
      host: "gitlab.example:8443",
      elsewhere: false,
    });
    expect(
      issueWebLink("https://gitlab.example/team/app/-/issues/3", "gitlab.example:443")?.elsewhere,
    ).toBe(false);
  });

  it("says when the link leads away from the tracker", () => {
    expect(issueWebLink("https://github.com@evil.example/x", "github.com")).toEqual({
      url: "https://github.com@evil.example/x",
      host: "evil.example",
      elsewhere: true,
    });
    expect(issueWebLink("https://gitlab.example:9000/x", "gitlab.example")?.elsewhere).toBe(true);
  });

  it("gives no link for anything else", () => {
    expect(issueWebLink("https://", "github.com")).toBeNull();
    expect(issueWebLink("javascript:alert(1)", "github.com")).toBeNull();
    expect(issueWebLink("mailto:someone@example.com", "github.com")).toBeNull();
    expect(issueWebLink("not a url", "github.com")).toBeNull();
  });
});
