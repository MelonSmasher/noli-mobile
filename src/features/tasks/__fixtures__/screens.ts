/**
 * Server answers for the populated Tasks screens (issue, attempt, board,
 * review, CI), in the contracts' shapes. Test-only.
 */
import type {
  ForgeBoardDefinition,
  ForgeBoardItem,
  ForgeBoardsResponse,
  ForgeCacheContext,
  ForgeCiJob,
  ForgeCiObservation,
  ForgeCiResponse,
  ForgeCiRun,
  ForgeIssue,
  ForgeIssuesResponse,
  ForgeIssueTimelineEntry,
  ForgeReviewDetail,
  ForgeReviewsResponse,
  ForgeReviewThread,
  Project,
  TaskAttemptHistory,
  TaskAttemptStatus,
  TaskProgressResponse,
  TaskPublication,
  WatchState,
  WatchSummary,
} from "@melonsmasher/noli-contracts";

import { handle, ISSUE, job, NOW, REPOSITORY, REVIEW, run } from "./forge";

export const PROJECT_ID = "p1";
export const SHA = "0123456789abcdef0123456789abcdef01234567";

/** A GitLab project whose repository is connected to its forge account. */
export const PROJECT: Project = {
  id: PROJECT_ID,
  name: "noli",
  path: "/Users/dev/src/noli",
  is_git: true,
  default_branch: "main",
  revision: 1,
  repository: {
    forge: "gitlab",
    host: "git.example.com",
    key: "git.example.com/group/project",
    origin: REPOSITORY.origin,
    path: "group/project",
    remote: "git@git.example.com:group/project.git",
    stable: REPOSITORY.id,
    web_url: "https://git.example.com/group/project",
  },
} as Project;

export const CONTEXT: ForgeCacheContext = {
  account: "acct-1",
  authorization_generation: 1,
  origin_revision: 1,
  repository: REPOSITORY,
};

const OWNER = { type: "repository" as const, repository: REPOSITORY, account: "acct-1" };
const SNAPSHOT = {
  fetched_ms: NOW,
  freshness: { state: "fresh" as const, checked_ms: NOW },
  validators: {},
};
const USER = { id: "7", login: "sam" };

export function issue(overrides: Partial<ForgeIssue> = {}): ForgeIssue {
  return {
    assignees: [USER],
    author: USER,
    body: "The pairing retry loses its backoff after a reconnect.",
    confidential: false,
    created_ms: NOW - 86_400_000,
    handle: ISSUE,
    labels: ["bug", "mesh"],
    milestone: null,
    state: "opened",
    title: "Keep the pairing backoff across reconnects",
    updated_ms: NOW - 3_600_000,
    ...overrides,
  };
}

export function issueDetail(value: ForgeIssue = issue()): ForgeIssuesResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: { ...SNAPSHOT, data: { type: "detail", value } },
  };
}

export function issueTimeline(items: readonly ForgeIssueTimelineEntry[]): ForgeIssuesResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: {
      ...SNAPSHOT,
      data: { type: "timeline", value: { items: [...items], truncated: false } },
    },
  };
}

export function comment(id: string, body: string): ForgeIssueTimelineEntry {
  return { author: USER, body, created_ms: NOW - 7_200_000, event: "comment", id };
}

/** An attempt on ISSUE; `thread_created` attempts have progress and watches. */
export function attempt(
  overrides: { id?: string; state?: string; thread?: boolean; blocked?: string | null } = {},
): TaskAttemptHistory {
  const id = overrides.id ?? "a1";
  const association = {
    attempt_id: id,
    issue: ISSUE,
    machine_id: "mac",
    project_id: PROJECT_ID,
    provenance: {
      context: CONTEXT,
      fetched_ms: NOW,
      issue: ISSUE,
      snapshot_revision: "1",
    },
    thread_id: `thread-${id}`,
  };
  return {
    admission: {
      attempt_id: id,
      created_ms: NOW - 600_000,
      revision: 4,
      role: "writer",
      state: overrides.state ?? "active",
      updated_ms: NOW - 60_000,
    },
    attempt: {
      association,
      base: "refs/remotes/origin/main",
      base_oid: SHA,
      blocked_reason: overrides.blocked ?? null,
      branch: `noli/issue-12-${id}`,
      branch_created: true,
      created_ms: NOW - 600_000,
      phase: "active",
      revision: 4,
      role: "writer",
      seed_created: true,
      settings: { approval: "agent_default" },
      thread_created: overrides.thread ?? true,
      updated_ms: NOW - 60_000,
      watcher_id: null,
      workspace_path: `/Users/dev/src/noli-worktrees/${id}`,
      worktree_created: true,
    },
    handoffs: [],
    lifecycle: [],
  } as unknown as TaskAttemptHistory;
}

export function attemptStatus(history: TaskAttemptHistory, serverId = "srv-1"): TaskAttemptStatus {
  return {
    admission: history.admission,
    endpoint: { association: history.attempt.association, server_id: serverId },
  };
}

export function progress(
  history: TaskAttemptHistory,
  kind: TaskPublication["kind"],
  status: TaskPublication["status"] | null,
): TaskProgressResponse {
  const association = history.attempt.association;
  return {
    type: "status",
    admission: history.admission,
    policy: { attempt_id: association.attempt_id, policy: "off", revision: 1 },
    publication: status
      ? {
          admission_revision: 4,
          association,
          command_id: `cmd-${kind}`,
          desired_body: "Working on it.",
          desired_digest: "d".repeat(64),
          event_revision: 1,
          kind,
          revision: 1,
          status,
          updated_ms: NOW - 60_000,
        }
      : null,
  } as TaskProgressResponse;
}

export function watch(id: string, state: WatchState, target = ISSUE): WatchSummary {
  return {
    attention_events: 0,
    due_ms: NOW + 60_000,
    id,
    owner: { context: CONTEXT, project_id: PROJECT_ID, thread_id: "thread-a1" },
    pending_events: 0,
    state,
    target: { kind: "issue", handle: target },
  };
}

export const BOARD_ID = { provider: "gitlab" as const, board_id: "b1" };

export function boards(): ForgeBoardsResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: {
      ...SNAPSHOT,
      data: {
        type: "boards",
        value: { items: [{ id: BOARD_ID, name: "Development" }], truncated: false },
      },
    },
  };
}

export function boardDefinition(
  lists: readonly string[] = ["To do", "Doing", "Done"],
): ForgeBoardsResponse {
  const value: ForgeBoardDefinition = {
    provider: "gitlab",
    board_id: "b1",
    can_update: true,
    name: "Development",
    lists: lists.map((name, index) => ({
      id: `list-${index}`,
      name,
      scope: { type: "label", name: name.toLowerCase() },
    })),
    scope: { labels: [] },
  };
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: { ...SNAPSHOT, data: { type: "definition", value } },
  };
}

export function boardItem(number: string, title: string): ForgeBoardItem {
  return {
    fields: [],
    handle: handle("issue", number, `item-${number}`),
    issue: handle("issue", number),
    title,
    updated_at: "2027-01-15T10:00:00Z",
  };
}

export function boardItems(items: readonly ForgeBoardItem[]): ForgeBoardsResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: {
      ...SNAPSHOT,
      data: { type: "items", value: { items: [...items], truncated: false } },
    },
  };
}

export function review(overrides: Partial<ForgeReviewDetail> = {}): ForgeReviewDetail {
  return {
    actor: USER,
    base_ref: "main",
    body: "Keeps the backoff state on the pairing session.",
    draft: false,
    handle: REVIEW,
    head_ref: "noli/issue-12-a1",
    open: true,
    permissions: {
      comment: true,
      github_review: false,
      gitlab_approve: true,
      gitlab_unapprove: false,
      request_reviewers: true,
      update: true,
    },
    reviewers: [],
    revision: {
      base_sha: "b".repeat(40),
      head_sha: SHA,
      updated_at: "2027-01-15T10:00:00Z",
    },
    title: "Keep the pairing backoff across reconnects",
    ...overrides,
  };
}

export function reviewDetail(value: ForgeReviewDetail = review()): ForgeReviewsResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: { ...SNAPSHOT, data: { kind: "detail", data: value } },
  };
}

export function thread(id: string, bodies: readonly string[]): ForgeReviewThread {
  return {
    can_reply: true,
    can_resolve: true,
    can_unresolve: false,
    comments: bodies.map((body, index) => ({
      author: { id: String(index), login: index % 2 ? "reviewer" : "sam" },
      body,
      created_at: "2027-01-15T10:00:00Z",
      id: `${id}-c${index}`,
    })),
    comments_truncated: false,
    handle: handle("thread" as never, id),
    line: 42,
    outdated: false,
    path: "src/pairing.rs",
    resolved: false,
  };
}

export function reviewThreads(items: readonly ForgeReviewThread[]): ForgeReviewsResponse {
  return {
    context: CONTEXT,
    owner: OWNER,
    snapshot: {
      ...SNAPSHOT,
      data: { kind: "threads", data: { items: [...items], truncated: false } },
    },
  };
}

/** CI for SHA: one pipeline with `jobs`, plus a required external status. */
export function ci(
  jobs: readonly ForgeCiJob[] = [
    job({ name: "lint", status: "success", handle: handle("job", "1") }),
    job({
      name: "test",
      status: "failed",
      failure_reason: "script_failure",
      handle: handle("job", "2"),
    }),
    job({ name: "build", status: "running", handle: handle("job", "3") }),
  ],
  pipeline: ForgeCiRun = run({ sha: SHA, status: "failed" }),
): ForgeCiResponse {
  const observation: ForgeCiObservation = {
    bridges: [],
    checks: [
      {
        id: "s1",
        kind: "external_status",
        name: "security/scan",
        required: true,
        sha: SHA,
        status: "success",
      },
    ],
    complete: true,
    jobs: [...jobs],
    limitations: [],
    requirements: { checks: [{ name: "security/scan" }], complete: true },
    runs: [pipeline],
    selection: { sha: SHA, git_ref: "main", review: null, run: null, attempt: null },
    suites: [],
  } as ForgeCiObservation;
  return {
    context: CONTEXT,
    fetched_ms: NOW,
    freshness: { state: "fresh", checked_ms: NOW },
    observation,
  };
}
