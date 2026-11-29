import { CAPABILITIES } from "@melonsmasher/noli-contracts";
import type {
  ForgeMergePreview,
  ForgeMutationPayload,
  UiCommand,
} from "@melonsmasher/noli-contracts";

import { approvalView, ISSUE, job, NOW, REVIEW, run, SUBJECT } from "../__fixtures__/forge";
import { decision } from "./approvals";
import { attemptActions, attemptStatus } from "./attempts";
import { ciControls, inertLog, isExactSha } from "./ci";
import {
  commandEffect,
  DESKTOP_ONLY_COMMANDS,
  PHONE_PAYLOAD_KINDS,
  TASKS_COMMANDS,
  TasksCommandRefused,
} from "./commands";
import { issueLimitNotice, nextIssuePage } from "./issues";
import { tasksAvailable } from "./project";
import { mergeProposal } from "./proposals";
import { sameValue } from "./equal";
import { facadeOrder } from "../testing/facade-order";
import { effectiveTier, payloadTier } from "./tiers";
import { approvalStatus, staleReason } from "./wording";

const prepare = (payload: ForgeMutationPayload): UiCommand => ({
  command: "forge.approvals",
  subject: SUBJECT,
  request: {
    op: "prepare",
    proposal: { target: ISSUE, payload, precondition: { kind: "create" } },
  },
});

describe("reachable commands", () => {
  it("issues no desktop-only command and nothing outside the contract", () => {
    const issued = Object.keys(TASKS_COMMANDS);
    const known = new Set([
      ...CAPABILITIES.baseline_commands,
      ...CAPABILITIES.features.flatMap((feature) => feature.commands),
    ]);
    expect(issued.filter((name) => !known.has(name))).toEqual([]);
    expect(
      issued.filter((name) => (DESKTOP_ONLY_COMMANDS as readonly string[]).includes(name)),
    ).toEqual([]);
    for (const name of DESKTOP_ONLY_COMMANDS) {
      expect(() => commandEffect({ command: name } as UiCommand)).toThrow(TasksCommandRefused);
    }
  });

  it("refuses account, grant and policy ops of commands it does use", () => {
    const refused: UiCommand[] = [
      { command: "forge", request: { op: "connections" } },
      {
        command: "forge",
        request: {
          op: "bind_repository",
          account: "a",
          repository:
            SUBJECT.kind === "repository_human" ? SUBJECT.repository : (undefined as never),
        },
      },
      { command: "forge.approvals", subject: SUBJECT, request: { op: "list_grants" } },
      {
        command: "forge.approvals",
        subject: SUBJECT,
        request: { op: "revoke_grant", grant_id: "g" },
      },
      {
        command: "task.progress",
        thread_id: "t",
        request: { type: "set_policy", attempt_id: "a", expected_revision: 1, policy: "off" },
      },
      {
        command: "forge.ci_data",
        owner: { type: "thread", thread_id: "t" },
        request: {
          selection: { sha: "s", run: ISSUE, job: ISSUE },
          action: { type: "download_artifact", artifact_id: "1" },
        },
      },
    ];
    for (const command of refused)
      expect(() => commandEffect(command)).toThrow(TasksCommandRefused);
  });

  it("never prepares a release or administration payload", () => {
    const refused: ForgeMutationPayload[] = [
      { kind: "release", operation: { action: "delete_release" } as never },
      { kind: "variables", operation: {} as never },
      { kind: "repository_admin", operation: {} as never },
      { kind: "comment", body: "x" },
      {
        kind: "issue",
        mutation: {
          action: "delete_own_comment",
          comment: ISSUE,
          expected_body: "",
          expected_updated_at: "",
        },
      },
      { kind: "ci", action: { action: "delete_cache", cache: {} as never } },
    ];
    for (const payload of refused)
      expect(() => commandEffect(prepare(payload))).toThrow(TasksCommandRefused);
    expect(
      commandEffect(prepare({ kind: "issue", mutation: { action: "comment", body: "x" } })),
    ).toBe("mutate");
  });

  it("reads with call and writes through the journal", () => {
    expect(
      commandEffect({
        command: "forge.approvals",
        subject: SUBJECT,
        request: { op: "read", operation_id: "o" },
      }),
    ).toBe("read");
    expect(
      commandEffect({
        command: "forge.approvals",
        subject: SUBJECT,
        request: {
          op: "decide",
          answer: { operation_id: "o", digest: "d", decision: { decision: "deny" } },
        },
      }),
    ).toBe("mutate");
    expect(
      commandEffect({ command: "tasks.dispatcher_resume", project_id: "p", expected_epoch: 3 }),
    ).toBe("mutate");
    expect(
      commandEffect({
        command: "forge.issues",
        owner: { type: "thread", thread_id: "t" },
        request: { offline: false, read: { action: "detail", handle: ISSUE } },
      }),
    ).toBe("read");
  });

  it("offers Tasks only on servers that granted every family", () => {
    expect(
      tasksAvailable(["tasks@1", "forge.reads@1", "forge.approvals@1", "forge.accounts@1"]),
    ).toBe(true);
    expect(tasksAvailable(["tasks@1", "forge.reads@1", "forge.approvals@1"])).toBe(false);
    expect(tasksAvailable([])).toBe(false);
  });
});

describe("tiers (ForgeWriteClass::tier, forge_approvals.rs:60-110)", () => {
  const ciRun = run();
  const ciJob = job();
  const cases: [string, ForgeMutationPayload, string][] = [
    ["comment", { kind: "issue", mutation: { action: "comment", body: "x" } }, "low_impact"],
    ["labels", { kind: "issue", mutation: { action: "add_labels", labels: ["a"] } }, "low_impact"],
    [
      "remove label",
      { kind: "issue", mutation: { action: "remove_label", label: "a" } },
      "low_impact",
    ],
    ["assignees", { kind: "issue", mutation: { action: "assignees", users: ["a"] } }, "low_impact"],
    [
      "create issue",
      { kind: "issue", mutation: { action: "create", title: "t", body: "" } },
      "operation",
    ],
    ["edit issue", { kind: "issue", mutation: { action: "edit", title: "t" } }, "operation"],
    ["milestone", { kind: "issue", mutation: { action: "milestone", title: "m" } }, "operation"],
    [
      "sub-issue",
      { kind: "issue", mutation: { action: "add_sub_issue", child: ISSUE } },
      "operation",
    ],
    ["close", { kind: "issue", mutation: { action: "state", closed: true } }, "operation"],
    [
      "board move",
      {
        kind: "board",
        mutation: {
          action: "move",
          board_id: "b",
          source: { id: "1", name: "a", scope: { type: "label", name: "a" } },
          target: { id: "2", name: "b", scope: { type: "label", name: "b" } },
        },
      },
      "operation",
    ],
    [
      "decompose",
      { kind: "decompose", batch: { items: [{ item_id: "1", title: "t", body: "" }] } },
      "operation",
    ],
    ["review update", { kind: "review", action: { action: "update", title: "t" } }, "operation"],
    [
      "gitlab approve",
      { kind: "review", action: { action: "gitlab_approval", approve: true } },
      "operation",
    ],
    [
      "merge",
      {
        kind: "merge",
        action: { head_sha: "a".repeat(40), target_ref: "main", method: "squash", mode: "merge" },
      },
      "destructive",
    ],
    [
      "trigger",
      {
        kind: "ci",
        action: { action: "trigger_pipeline", git_ref: "main", sha: "a".repeat(40), variables: {} },
      },
      "operation",
    ],
    ["retry", { kind: "ci", action: { action: "retry_job", run: ciRun, job: ciJob } }, "operation"],
    ["cancel run", { kind: "ci", action: { action: "cancel_run", run: ciRun } }, "destructive"],
    [
      "cancel job",
      { kind: "ci", action: { action: "cancel_job", run: ciRun, job: ciJob } },
      "destructive",
    ],
    ["play", { kind: "ci", action: { action: "play_job", run: ciRun, job: ciJob } }, "highest"],
    [
      "environment",
      { kind: "ci", action: { action: "approve_environment", run: ciRun, environment_id: "e" } },
      "highest",
    ],
  ];
  it.each(cases)("%s", (_name, payload, tier) => {
    expect(payloadTier(payload as never)).toBe(tier);
  });

  it("covers every payload kind the phone prepares", () => {
    const kinds = new Set(cases.map(([, payload]) => payload.kind));
    expect([...PHONE_PAYLOAD_KINDS].filter((kind) => !kinds.has(kind))).toEqual([]);
  });

  it("never relaxes a binding below the payload's tier", () => {
    const merge = cases.find(([name]) => name === "merge")![1];
    expect(effectiveTier("operation", merge)).toBe("destructive");
    expect(effectiveTier("destructive", cases[0]![1])).toBe("destructive");
  });
});

describe("decisions", () => {
  const merge: ForgeMutationPayload = {
    kind: "merge",
    action: { head_sha: "a".repeat(40), target_ref: "main", method: "squash", mode: "merge" },
  };

  it("an approval of a destructive write needs the separate confirmation", () => {
    const view = approvalView(merge, REVIEW, "destructive");
    expect(decision(view, true, false)).toBeNull();
    expect(decision(view, true, true)).toEqual({
      operation_id: "op-1",
      digest: "d".repeat(64),
      decision: {
        decision: "approve",
        destructive_confirmation: { operation_id: "op-1", digest: "d".repeat(64) },
      },
    });
  });

  it("a CI cancel bound too low still needs the confirmation", () => {
    const view = approvalView(
      { kind: "ci", action: { action: "cancel_run", run: run() } },
      run().handle,
      "operation",
    );
    expect(decision(view, true, false)).toBeNull();
  });

  it("deny and low-impact approval need no confirmation and carry the shown digest", () => {
    const view = approvalView(
      { kind: "issue", mutation: { action: "comment", body: "x" } },
      ISSUE,
      "low_impact",
    );
    expect(decision(view, true, false)?.decision).toEqual({
      decision: "approve",
      destructive_confirmation: null,
    });
    expect(decision(approvalView(merge, REVIEW, "destructive"), false, false)?.decision).toEqual({
      decision: "deny",
    });
  });
});

describe("wording (one glyph, plain English with tense)", () => {
  const merge: ForgeMutationPayload = {
    kind: "merge",
    action: { head_sha: "a".repeat(40), target_ref: "main", method: "squash", mode: "merge" },
  };
  it.each([
    [{}, "waiting", "Merge MR !15"],
    [{ state: "approved" as const }, "running", "Merging MR !15"],
    [{ state: "consumed" as const, operation: "acknowledged" as const }, "done", "Merged MR !15"],
    [
      { state: "consumed" as const, operation: "failed" as const },
      "failed",
      "Couldn't merge MR !15",
    ],
    [{ state: "denied" as const }, "stopped", "Didn't merge MR !15"],
    [
      { state: "consumed" as const, operation: "unknown" as const },
      "unknown",
      "May have merged MR !15",
    ],
    [{ expires: NOW - 1 }, "stopped", "Didn't merge MR !15"],
  ])("%j", (overrides, kind, label) => {
    expect(approvalStatus(approvalView(merge, REVIEW, "destructive", overrides), NOW)).toEqual({
      kind,
      label,
    });
  });

  it("names why an approval is read-only", () => {
    expect(staleReason(approvalView(merge, REVIEW, "destructive"), NOW)).toBeNull();
    expect(
      staleReason(approvalView(merge, REVIEW, "destructive", { state: "revoked" }), NOW),
    ).toMatch(/Revoked/);
    expect(staleReason(approvalView(merge, REVIEW, "destructive", { expires: NOW }), NOW)).toMatch(
      /Expired/,
    );
  });
});

describe("merge proposals", () => {
  const action = {
    head_sha: "a".repeat(40),
    target_ref: "main",
    method: "squash" as const,
    mode: "merge" as const,
  };
  const preview = (head: string): ForgeMergePreview => ({
    actor: { id: "7", login: "sam" },
    blockers: [],
    target: REVIEW,
    snapshot: {
      action: { ...action, head_sha: head },
      actor_id: "7",
      approval_digest: "a",
      ci_digest: "c",
      protection_digest: "p",
      checks: [],
      required_approvals: 1,
      requirements: { checks: [], complete: true },
      revision: {
        head_ref: "feature",
        head_repository_id: "42",
        head_sha: head,
        target_ref: "main",
        target_sha: "b".repeat(40),
      },
    },
  });
  it("binds the exact preview snapshot", () => {
    const proposal = mergeProposal(preview(action.head_sha), REVIEW, action);
    expect(proposal.precondition).toEqual({
      kind: "exact_merge",
      snapshot: preview(action.head_sha).snapshot,
    });
  });
  it("refuses a preview of another head", () => {
    expect(() => mergeProposal(preview("c".repeat(40)), REVIEW, action)).toThrow(/preview changed/);
  });
  it("accepts the preview as the facade delivers it, keys sorted", () => {
    const delivered = facadeOrder(preview(action.head_sha));
    expect(Object.keys(delivered.snapshot.action)).toEqual([
      "head_sha",
      "method",
      "mode",
      "target_ref",
    ]);
    expect(mergeProposal(delivered, facadeOrder(REVIEW), action).payload).toEqual({
      kind: "merge",
      action,
    });
  });
});

describe("sameValue", () => {
  it("compares JSON values whatever their key order", () => {
    const phone = {
      origin: "https://git.selfhosted.example",
      id: { provider: "gitlab", project_id: "39" },
    };
    expect(sameValue(phone, facadeOrder(phone))).toBe(true);
    expect(sameValue(phone, { ...phone, id: { provider: "gitlab", project_id: "40" } })).toBe(
      false,
    );
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue({ a: undefined }, {})).toBe(true);
  });
});

describe("CI", () => {
  it("renders escape sequences and markup inert", () => {
    const text = inertLog(
      "\u001b[31mred\u001b[0m <b>bold</b>\u001b]8;;https://x\u0007link\u001b]8;;\u0007\r\nnext\u0000",
    );
    expect(text).toBe("red <b>bold</b>link\nnext\\u0000");
    expect(text).not.toMatch(/\u001b/);
  });
  it("takes only exact commits", () => {
    expect(isExactSha("a".repeat(40))).toBe(true);
    expect(isExactSha("a".repeat(64))).toBe(true);
    expect(isExactSha("main")).toBe(false);
    expect(isExactSha("A".repeat(40))).toBe(false);
  });
  it("offers cancel for a running job and nothing for stale data", () => {
    const fresh = { state: "fresh" as const, checked_ms: NOW };
    expect(ciControls(run(), job(), fresh).map((control) => control.action.action)).toEqual([
      "cancel_job",
    ]);
    expect(
      ciControls(run(), job({ status: "manual" }), fresh).map((control) => control.action.action),
    ).toEqual(["play_job"]);
    expect(
      ciControls(run(), job(), { state: "stale", checked_ms: NOW, reason: "offline" }),
    ).toEqual([]);
  });
});

describe("issues", () => {
  it("stops at page 20 with the limit notice", () => {
    expect(nextIssuePage({ items: [], next_page: 21, truncated: false })).toBeNull();
    expect(issueLimitNotice(20, { items: [], next_page: 21, truncated: false })).toMatch(
      /first 1000 issues/,
    );
    expect(issueLimitNotice(3, { items: [], next_page: 4, truncated: false })).toBeNull();
  });
});

describe("attempts", () => {
  it("stopped attempts only continue; active ones stop", () => {
    const history = (state: string, phase = "active") =>
      ({
        admission: { state, role: "writer", revision: 1 },
        attempt: { phase, association: { attempt_id: "a" } },
        handoffs: [],
      }) as never;
    expect(attemptActions(history("stopped"))).toEqual(["continue"]);
    expect(attemptActions(history("active"))).toEqual(["stop"]);
    expect(attemptStatus(history("stopped"))).toEqual({ kind: "stopped", label: "Stopped" });
    expect(attemptActions(history("reserved", "worktree"))).toEqual(["resume", "compensate"]);
  });
});
