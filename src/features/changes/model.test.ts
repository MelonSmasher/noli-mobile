import type { FileChange, WorkspaceGitState, WorkspaceState } from "@melonsmasher/noli-contracts";

import { threadSummary } from "../../storage/testing/fixtures";
import {
  badgeLabel,
  commitGate,
  diffBody,
  diffDigest,
  diffLineCount,
  fileStat,
  hunkReference,
  isViewed,
  pushGate,
  pushRemote,
  RENDER_CAP,
  selectionReference,
  utf8Length,
  wordRanges,
  type DiffRow,
  type GateInput,
} from "./model";

const FROM = { machineId: "mac", threadId: "t1", path: "src/app.ts" };

function git(overrides: Partial<WorkspaceGitState> = {}): WorkspaceGitState {
  return {
    is_git: true,
    has_commits: true,
    head: "0123456789abcdef0123456789abcdef01234567",
    branch: "feature",
    default_branch: "main",
    upstream: "origin/feature",
    ahead: 2,
    behind: 0,
    dirty: true,
    remotes: [
      { name: "origin", fetch_url: "git@example.com:a/b.git", push_url: "git@example.com:a/b.git" },
    ],
    checked_ms: 1,
    ...overrides,
  };
}

function workspace(changes: FileChange[], overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return { thread_id: "t1", changes, checked_ms: 1, content_id: "c1", git: git(), ...overrides };
}

const file = (path: string, overrides: Partial<FileChange> = {}): FileChange => ({
  path,
  kind: "modified",
  additions: 1,
  deletions: 1,
  ...overrides,
});

const rows = (text: string): readonly DiffRow[] => {
  const body = diffBody({ path: FROM.path, diff: text, binary: false });
  if (body.kind !== "lines") throw new Error(`expected lines, got ${body.kind}`);
  return body.rows;
};

const TWO_HUNKS = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "@@ -10,2 +10,3 @@ function f() {",
  " x();",
  "+y();",
  " z();",
  "",
].join("\n");

describe("render cap", () => {
  it("counts UTF-8 bytes, surrogate pairs as four", () => {
    expect(utf8Length("aé€😀")).toBe(1 + 2 + 3 + 4);
  });

  it("counts lines as the parser splits them", () => {
    expect(diffLineCount("")).toBe(0);
    expect(diffLineCount("a")).toBe(1);
    expect(diffLineCount("a\n")).toBe(1);
    expect(diffLineCount("a\nb\n")).toBe(2);
  });

  it("renders exactly the line cap and refuses one more, without parsing", () => {
    const lines = (count: number) =>
      ["@@ -0,0 +1," + count + " @@", ...Array.from({ length: count - 1 }, () => "+x")].join("\n");
    expect(diffBody({ path: "a", diff: lines(RENDER_CAP.lines), binary: false }).kind).toBe(
      "lines",
    );
    expect(diffBody({ path: "a", diff: lines(RENDER_CAP.lines + 1), binary: false })).toEqual({
      kind: "overCap",
      bytes: expect.any(Number),
      lines: RENDER_CAP.lines + 1,
    });
  });

  it("refuses a diff over the byte cap even with few lines", () => {
    const diff = `@@ -0,0 +1,1 @@\n+${"é".repeat(RENDER_CAP.bytes / 2)}`;
    const body = diffBody({ path: "a", diff, binary: false });
    expect(body.kind).toBe("overCap");
    expect(body.kind === "overCap" && body.bytes).toBeGreaterThan(RENDER_CAP.bytes);
  });

  it("names binary and empty diffs instead of rendering them", () => {
    expect(diffBody({ path: "a.png", diff: "", binary: true }).kind).toBe("binary");
    expect(diffBody({ path: "a", diff: "", binary: false }).kind).toBe("empty");
  });
});

describe("rows", () => {
  it("numbers lines, strips the prefix and records each line's hunk", () => {
    const parsed = rows(TWO_HUNKS);
    const changed = parsed.find((row) => row.kind === "add" && row.content === "const b = 3;")!;
    expect(changed).toMatchObject({ newLine: 2, hunk: 3 });
    expect(parsed.find((row) => row.content === "y();")).toMatchObject({ newLine: 11, hunk: 8 });
    expect(parsed[0]).toMatchObject({ kind: "meta", hunk: -1 });
  });

  it("emphasises only the changed characters of a paired line", () => {
    const parsed = rows(TWO_HUNKS);
    expect(parsed.find((row) => row.kind === "del")!.words).toEqual([{ start: 10, end: 11 }]);
    expect(parsed.find((row) => row.kind === "add")!.words).toEqual([{ start: 10, end: 11 }]);
    // An unpaired addition has nothing to compare with.
    expect(parsed.find((row) => row.content === "y();")!.words).toBeNull();
  });

  it("does not emphasise a line rewritten end to end or one too long to compare cheaply", () => {
    expect(wordRanges("abc", "xyz")).toEqual({ removed: null, added: null });
    expect(wordRanges("a".repeat(1001), "b".repeat(1001))).toEqual({ removed: null, added: null });
  });
});

describe("context chips", () => {
  it("captures a hunk with its header, lines, file and line range", () => {
    const parsed = rows(TWO_HUNKS);
    const reference = hunkReference(parsed, 8, FROM, 5);
    expect(reference).toEqual({
      version: 1,
      kind: "review",
      label: "Diff · src/app.ts",
      mode: "captured",
      capturedAt: 5,
      source: { ...FROM, lineStart: 10, lineEnd: 12 },
      text: "File: src/app.ts\n@@ -10,2 +10,3 @@ function f() {\n x();\n+y();\n z();",
    });
  });

  it("captures only the selected lines, in either tap order", () => {
    const parsed = rows(TWO_HUNKS);
    const forward = selectionReference(parsed, 5, 6, FROM, 5);
    const backward = selectionReference(parsed, 6, 5, FROM, 5);
    expect(forward).toEqual(backward);
    expect(forward.text).toBe("-const b = 2;\n+const b = 3;");
    expect(forward.label).toBe("Review · src/app.ts");
    expect(forward.source).toEqual({ ...FROM, lineStart: 2, lineEnd: 2 });
  });

  it("uses old-file lines for a deletion-only selection", () => {
    const parsed = rows(TWO_HUNKS);
    expect(selectionReference(parsed, 5, 5, FROM, 5).source).toMatchObject({
      lineStart: 2,
      lineEnd: 2,
    });
  });
});

describe("badge", () => {
  it("shows — before the first state, 0 when clean and one per file including untracked", () => {
    expect(badgeLabel(null)).toBe("—");
    expect(badgeLabel(workspace([]))).toBe("0");
    expect(
      badgeLabel(
        workspace([file("a"), file("b", { kind: "untracked", additions: 0, deletions: 0 })]),
      ),
    ).toBe(2);
  });

  it("shows nothing for a folder that is not a Git repository", () => {
    expect(badgeLabel(workspace([], { git: git({ is_git: false }) }))).toBeUndefined();
  });
});

describe("gates", () => {
  const base: GateInput = {
    online: true,
    thread: threadSummary("t1", 4),
    workspace: workspace([file("a")]),
    git: git(),
    busy: false,
  };

  it("allows commit only online, idle, unarchived, in Git, with changes and nothing running", () => {
    expect(commitGate(base, "Studio")).toBeNull();
    expect(commitGate({ ...base, online: false }, "Studio")).toBe("Studio is offline.");
    expect(commitGate({ ...base, busy: true }, "Studio")).toMatch(/Another Git action/);
    expect(commitGate({ ...base, workspace: workspace([]) }, "Studio")).toMatch(/no changes/);
    for (const activity of ["running", "waiting", "starting", "needs_input", "settling"] as const)
      expect(
        commitGate({ ...base, thread: threadSummary("t1", 4, { activity }) }, "Studio"),
      ).toMatch(/finish/);
    expect(
      commitGate({ ...base, thread: threadSummary("t1", 4, { state: "archived" }) }, "Studio"),
    ).toMatch(/read-only/);
    expect(commitGate({ ...base, git: git({ is_git: false }) }, "Studio")).toMatch(/not a Git/);
  });

  it("allows push on a branch with commits to send or no upstream yet", () => {
    expect(pushGate(base, "Studio")).toBeNull();
    expect(pushGate({ ...base, git: git({ ahead: 0 }) }, "Studio")).toMatch(/up to date/);
    expect(pushGate({ ...base, git: git({ ahead: 0, upstream: null }) }, "Studio")).toBeNull();
    expect(pushGate({ ...base, git: git({ branch: null }) }, "Studio")).toMatch(/detached/);
    expect(pushGate({ ...base, git: git({ remotes: [] }) }, "Studio")).toMatch(/no remotes/);
    expect(pushGate({ ...base, online: false }, "Studio")).toBe("Studio is offline.");
  });

  it("pushes to the upstream's remote, else the only one, else asks", () => {
    const two = [
      { name: "origin", fetch_url: "o", push_url: "o" },
      { name: "fork", fetch_url: "f", push_url: "f" },
    ];
    expect(pushRemote(git({ remotes: two, upstream: "fork/feature" }))?.name).toBe("fork");
    expect(pushRemote(git({ upstream: null }))?.name).toBe("origin");
    expect(pushRemote(git({ remotes: two, upstream: null }))).toBeNull();
  });
});

describe("viewed marks", () => {
  it("holds while the file is unchanged and clears when it changes", () => {
    const changed = file("a", { additions: 3 });
    const mark = { stat: fileStat(changed), digest: diffDigest("diff 1") };
    expect(isViewed(mark, changed, diffDigest("diff 1"))).toBe(true);
    // Not loaded yet: the counts stand in.
    expect(isViewed(mark, changed, null)).toBe(true);
    expect(isViewed(mark, changed, diffDigest("diff 2"))).toBe(false);
    expect(isViewed(mark, { ...changed, additions: 4 }, null)).toBe(false);
    expect(isViewed(undefined, changed, null)).toBe(false);
  });
});
