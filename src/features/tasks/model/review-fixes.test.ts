import type {
  ForgeCiCheck,
  ForgeCiObservation,
  TaskAttemptHistory,
} from "@melonsmasher/noli-contracts";

import { ISSUE, run } from "../__fixtures__/forge";
import { applyOlderPages, attemptStatus, mergeAttemptPage } from "./attempts";
import { ciEvidence, ciTriggerTarget, requirementMet } from "./ci";
import { editOwnComment, ownComments } from "./proposals";
import { continueRequest } from "./start";

// Regression tests for review findings in the Tasks model.

const history = (overrides: {
  state?: string;
  phase?: string;
  blocked?: string | null;
  branch?: string;
  id?: string;
  created?: number;
  revision?: number;
}): TaskAttemptHistory =>
  ({
    admission: {
      state: overrides.state ?? "stopped",
      role: "writer",
      revision: overrides.revision ?? 1,
    },
    attempt: {
      phase: overrides.phase ?? "active",
      blocked_reason: overrides.blocked ?? null,
      branch: overrides.branch ?? "noli/issue-12",
      base: "refs/remotes/origin/main",
      role: "writer",
      settings: { approval: "agent_default" },
      created_ms: overrides.created ?? 1,
      association: {
        attempt_id: overrides.id ?? "a1",
        project_id: "p",
        issue: ISSUE,
        thread_id: "t",
      },
    },
    handoffs: [],
    lifecycle: [],
  }) as unknown as TaskAttemptHistory;

describe("continue", () => {
  it("starts from the stopped attempt's own branch so its commits carry over", () => {
    const request = continueRequest(history({ branch: "noli/issue-12" }), "srv-1", "h1");
    expect(request.start.base).toBe("refs/heads/noli/issue-12");
    expect(request.start.base).not.toBe("refs/remotes/origin/main");
    expect(request).toMatchObject({
      handoff_id: "h1",
      source_machine_id: "srv-1",
      source_attempt_id: "a1",
    });
  });
});

describe("CI trigger target", () => {
  const sha = "f".repeat(40);
  it("triggers on the selected commit even when it has no runs", () => {
    expect(ciTriggerTarget(sha, "main", null)).toEqual({ sha, gitRef: "main" });
  });
  it("keeps the review head, not a merged-result run's commit", () => {
    const merged = run({ sha: "e".repeat(40), git_ref: "refs/merge-requests/15/merge" });
    expect(ciTriggerTarget(sha, null, merged)).toEqual({ sha, gitRef: null });
    expect(ciTriggerTarget(sha, "feature", merged).sha).toBe(sha);
  });
  it("takes the ref from a run of the same commit", () => {
    expect(ciTriggerTarget(sha, null, run({ sha, git_ref: "main" }))).toEqual({
      sha,
      gitRef: "main",
    });
  });
});

describe("attempt status", () => {
  it("a failed creation waits for recovery with its reason", () => {
    expect(
      attemptStatus(
        history({ state: "reserved", phase: "worktree", blocked: "The branch already exists." }),
      ),
    ).toEqual({
      kind: "waiting",
      label: "Needs recovery: The branch already exists.",
    });
  });
  it("a creation interrupted by a restart waits for recovery", () => {
    expect(attemptStatus(history({ state: "recovery_required", phase: "thread" })).kind).toBe(
      "waiting",
    );
  });
  it("a blocked reason wins over an active admission", () => {
    expect(attemptStatus(history({ state: "active", blocked: "Lost its worktree." })).kind).toBe(
      "waiting",
    );
  });
  it("compensated stays stopped even when it was blocked", () => {
    expect(attemptStatus(history({ phase: "compensated", blocked: "x" })).kind).toBe("stopped");
  });
});

describe("CI evidence", () => {
  const observation = (checks: number, suites: number) =>
    ({
      checks: Array.from({ length: checks }, (_, index) => ({ id: String(index) })),
      suites: Array.from({ length: suites }, (_, index) => ({ id: String(index) })),
    }) as unknown as ForgeCiObservation;
  it("tells no runs apart from no evidence", () => {
    expect(ciEvidence(observation(0, 0), 0)).toBe("none");
    expect(ciEvidence(observation(2, 0), 0)).toBe("checks");
    expect(ciEvidence(observation(0, 1), 0)).toBe("checks");
    expect(ciEvidence(observation(0, 0), 1)).toBe("runs");
  });
});

describe("older attempts", () => {
  it("merges an older page under the newer one without dropping rows", () => {
    const first = mergeAttemptPage(
      [],
      "mac",
      "srv-1",
      { attempts: [history({ id: "new", created: 2 })], next: "c1" },
      true,
    );
    const both = mergeAttemptPage(
      first,
      "mac",
      "srv-1",
      { attempts: [history({ id: "old", created: 1 })], next: null },
      true,
    );
    expect(both.map((row) => row.history.attempt.association.attempt_id)).toEqual(["new", "old"]);
  });
});

describe("editing your own comment", () => {
  const comments = [
    { author_id: "7", body: "mine", handle: ISSUE, updated_at: "2026-10-19T10:00:00Z" },
    { author_id: "8", body: "theirs", handle: ISSUE, updated_at: "2026-10-19T11:00:00Z" },
  ];
  it("lists only the acting account's comments, none without an identity", () => {
    expect(ownComments(comments, "7").map((comment) => comment.body)).toEqual(["mine"]);
    expect(ownComments(comments, null)).toEqual([]);
  });
  it("pins the expected body and timestamp read with the comment", () => {
    expect(editOwnComment(comments[0]!, "edited")).toEqual({
      action: "edit_own_comment",
      comment: ISSUE,
      body: "edited",
      expected_body: "mine",
      expected_updated_at: "2026-10-19T10:00:00Z",
    });
    expect(() => editOwnComment(comments[0]!, " ")).toThrow();
  });
});

describe("required checks", () => {
  const required = { name: "security/scan", app_id: "42", kind: "check_run" as const };
  const check = (overrides: Partial<ForgeCiCheck>): ForgeCiCheck => ({
    id: "c",
    kind: "check_run",
    name: "security/scan",
    app_id: "42",
    sha: "f".repeat(40),
    status: "completed",
    conclusion: "failure",
    ...overrides,
  });
  it("a same-name status from another app or kind is not the required evidence", () => {
    expect(requirementMet(required, check({ app_id: "99", conclusion: "success" }))).toBe(false);
    expect(
      requirementMet(
        required,
        check({ kind: "commit_status", app_id: null, conclusion: "success" }),
      ),
    ).toBe(false);
    expect(requirementMet(required, check({}))).toBe(true);
  });
  it("a requirement without an app or kind matches by name", () => {
    expect(requirementMet({ name: "security/scan" }, check({ kind: "external_status" }))).toBe(
      true,
    );
    expect(requirementMet({ name: "security/scan" }, check({ name: "lint" }))).toBe(false);
  });
});

describe("older attempt pages that fail", () => {
  const cursor = { serverId: "srv-1", account: "acct-1", before: "c1" };
  const newest = {
    machineId: "mac",
    serverId: "srv-1",
    history: history({ id: "a2", created: 2 }),
  };
  const timeout = {
    class: "unavailable" as const,
    code: "forge_unavailable",
    message: "GitLab timed out.",
  };
  it("keeps the cursor after a failed page, and the retry loads it and clears the error", () => {
    const failed = applyOlderPages(
      { rows: [newest], cursors: new Map([["mac", cursor]]), errors: new Map() },
      [{ machineId: "mac", cursor, page: null, error: timeout }],
    );
    expect(failed.cursors.get("mac")).toEqual(cursor);
    expect(failed.errors.get("mac")).toEqual(timeout);
    expect(failed.rows).toEqual([newest]);

    const retried = applyOlderPages(failed, [
      {
        machineId: "mac",
        cursor: failed.cursors.get("mac")!,
        page: { attempts: [history({ id: "a1", created: 1 })], next: null },
        error: null,
      },
    ]);
    expect(retried.rows.map((row) => row.history.attempt.association.attempt_id)).toEqual([
      "a2",
      "a1",
    ]);
    expect(retried.cursors.has("mac")).toBe(false);
    expect(retried.errors.has("mac")).toBe(false);
  });
  it("one machine's failure doesn't drop another's next cursor", () => {
    const other = { serverId: "srv-2", account: "acct-1", before: "d1" };
    const next = applyOlderPages(
      {
        rows: [],
        cursors: new Map([
          ["mac", cursor],
          ["pc", other],
        ]),
        errors: new Map(),
      },
      [
        { machineId: "mac", cursor, page: null, error: timeout },
        { machineId: "pc", cursor: other, page: { attempts: [], next: "d2" }, error: null },
      ],
    );
    expect(next.cursors.get("mac")).toEqual(cursor);
    expect(next.cursors.get("pc")).toEqual({ ...other, before: "d2" });
  });
});
