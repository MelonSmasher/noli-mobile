import type {
  ChangeRequest,
  GitActionRequest,
  GitActionResult,
  RepositoryIdentity,
  ThreadSummary,
  UiCommand,
} from "@melonsmasher/noli-contracts";

import type { StatusKind } from "../../brand";
import type { MutationOutcome } from "../../data";
import type { WorkspaceFeed } from "./feed";
import { reviewReference, type PushPlan } from "./model";

/*
 * Commit, push, review requests and linked-review upkeep from the Changes
 * screen. Every one goes through the data layer's journal
 * (`data.mutate`), so a lost answer is settled from the server's receipt and
 * never resent by itself; offline, the journal refuses and nothing is queued
 * by design. The server's Git locks and revisions decide; the phone passes the
 * revisions it showed the user so a stale view fails closed.
 *
 * The latest action's state lives on the thread's feed, so it outlives the
 * screen: leaving Changes during a three-minute commit and coming back shows
 * where it stands.
 */

export type ActionKind = "commit" | "push" | "review" | "refresh" | "unlink";

/** The status kinds an action passes through (never "stopped": actions aren't cancelled). */
export type ActionStatus = Exclude<StatusKind, "stopped">;

export interface ActionState {
  readonly kind: ActionKind;
  readonly status: ActionStatus;
  /** Plain English with tense: "Committing on Studio", then "Committed 1a2b3c4 to main". */
  readonly label: string;
  readonly detail: string | null;
  readonly commandId: string | null;
  /** What the row offers next: commit again after `commit.changed`, or ask the server what happened. */
  readonly next: "commitAgain" | "check" | null;
  /** How to read a result recovered later for an action of unknown outcome. */
  readonly labels?: ActionLabels;
  readonly startedMs: number;
}

/** How long the server may spend writing a commit message (Gateway bound). */
export const COMMIT_MESSAGE_LIMIT_S = 180;

/** Short object ID as Git prints it. */
const SHORT_SHA = 7;

/**
 * A thrown error's code and message: a facade `ClientError` carries the
 * server's UiError (`error.code`, `error.message`); others have their own.
 */
export function errorOf(error: unknown): { code: string; message: string } {
  if (error && typeof error === "object" && "error" in error) {
    const inner = error.error;
    if (inner && typeof inner === "object" && "code" in inner && "message" in inner)
      return { code: String(inner.code), message: String(inner.message) };
  }
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : "";
  return { code, message: error instanceof Error ? error.message : String(error) };
}

/** Starts `kind` unless an action is already running for this thread. */
function begin(
  feed: WorkspaceFeed,
  kind: ActionKind,
  label: string,
  detail: string | null,
): boolean {
  if (feed.action.get()?.status === "running") return false;
  feed.action.set({
    kind,
    status: "running",
    label,
    detail,
    commandId: null,
    next: null,
    startedMs: Date.now(),
  });
  return true;
}

function settle(feed: WorkspaceFeed, state: Omit<ActionState, "startedMs">): void {
  const started = feed.action.get()?.startedMs ?? Date.now();
  feed.action.set({ ...state, startedMs: started });
}

async function mutate(
  feed: WorkspaceFeed,
  command: UiCommand,
  expected: number | null,
): Promise<MutationOutcome | { state: "refused"; code: string; message: string }> {
  try {
    return await feed.data.mutate(feed.machineId, command, { expected });
  } catch (error) {
    // Offline or not admitted: nothing was journaled or sent.
    return { state: "refused", ...errorOf(error) };
  }
}

/**
 * `workspace.commit`: stages everything only when nothing is staged, writes a
 * Conventional-Commit message through the Gateway, rechecks the branch and
 * index, and commits locally. It never pushes. `expected` is the thread
 * revision the confirmation was opened at: if the thread moved since, the
 * server refuses rather than commit what the user didn't see.
 */
export async function commit(
  feed: WorkspaceFeed,
  machine: string,
  expected: number,
): Promise<void> {
  if (
    !begin(
      feed,
      "commit",
      `Committing on ${machine}`,
      `Writing the commit message; this can take up to ${COMMIT_MESSAGE_LIMIT_S / 60} minutes.`,
    )
  )
    return;
  const outcome = await mutate(
    feed,
    { command: "workspace.commit", thread_id: feed.threadId },
    expected,
  );
  await commitSettled(feed, machine, outcome);
}

async function commitSettled(
  feed: WorkspaceFeed,
  machine: string,
  outcome: MutationOutcome | { state: "refused"; code: string; message: string },
): Promise<void> {
  if (outcome.state === "succeeded") {
    await feed.readGit(true);
    const git = feed.view.get().git;
    const sha = git?.head?.slice(0, SHORT_SHA);
    settle(feed, {
      kind: "commit",
      status: "done",
      label: `Committed ${sha ? `${sha} ` : ""}${git?.branch ? `to ${git.branch}` : "locally"}`,
      detail: null,
      commandId: outcome.commandId,
      next: null,
    });
    return;
  }
  if (outcome.state === "unresolved") {
    settle(feed, {
      kind: "commit",
      status: "unknown",
      label: "Commit outcome unknown",
      detail: `The connection to ${machine} dropped before it answered. Check before committing again.`,
      commandId: outcome.commandId,
      next: "check",
    });
    return;
  }
  const error = outcome.state === "failed" ? outcome.error : outcome;
  const changed = error.code === "commit.changed";
  settle(feed, {
    kind: "commit",
    status: "failed",
    label: changed
      ? "Didn't commit: the changes moved while the message was written"
      : error.code === "commit.empty"
        ? "Didn't commit: nothing to commit"
        : `Commit failed: ${error.message}`,
    detail: changed
      ? "Your changes on the machine are untouched. Review them and commit again."
      : null,
    commandId: outcome.state === "failed" ? outcome.commandId : null,
    next: changed ? "commitAgain" : null,
  });
  await feed.readGit(true);
}

/** Asks the server what became of an action whose answer was lost. Never resends it. */
export async function checkOutcome(feed: WorkspaceFeed, machine: string): Promise<void> {
  const current = feed.action.get();
  if (!current?.commandId || current.status !== "unknown") return;
  try {
    const { record, result } = await feed.data.operationStatus(current.commandId);
    if (record.state === "succeeded") {
      const recovered = { state: "succeeded" as const, commandId: current.commandId, result };
      if (current.kind === "commit") await commitSettled(feed, machine, recovered);
      // The recovered result is read like a direct answer: its error, its approval, or its absence.
      else if (current.labels) gitActionSettled(feed, current.kind, recovered, current.labels);
      await feed.readGit(true);
    } else if (record.state === "failed" || record.state === "not_received") {
      settle(feed, {
        ...current,
        status: "failed",
        label:
          record.state === "not_received"
            ? `${machine} never received it`
            : `Failed (${record.errorCode ?? "unknown error"})`,
        detail: null,
        next: null,
      });
      await feed.readGit(true);
    } else settle(feed, { ...current, detail: `${machine} is still working on it.` });
  } catch (error) {
    settle(feed, { ...current, detail: `Couldn't check: ${errorOf(error).message}` });
  }
}

export interface ActionLabels {
  readonly done: string;
  readonly failed: string;
  readonly unknown: string;
}

/** Git actions whose result says whether they fully worked (`GitActionResult.error`, `.approval`). */
const RESULT_BEARING: Readonly<Partial<Record<ActionKind, true>>> = { push: true, review: true };

/**
 * Settles an action from its outcome. A git action's result decides: an
 * error after partial work is a failure, a review is waiting only when the
 * server really prepared an approval, and a success whose result the server
 * no longer keeps is unknown, never claimed.
 */
function gitActionSettled(
  feed: WorkspaceFeed,
  kind: ActionKind,
  outcome: MutationOutcome | { state: "refused"; code: string; message: string },
  labels: ActionLabels,
): GitActionResult | null {
  if (outcome.state === "succeeded") {
    const result =
      outcome.result?.command === "workspace.git_action" ? outcome.result.result : null;
    const base = { kind, commandId: outcome.commandId, labels };
    if (result) feed.applyGit(result.state);
    if (RESULT_BEARING[kind] && !result) {
      settle(feed, {
        ...base,
        status: "unknown",
        label: labels.unknown,
        detail:
          "It ran, but the server no longer has its result. Check the repository and the thread.",
        next: null,
      });
      return null;
    }
    if (result?.error) {
      settle(feed, {
        ...base,
        status: "failed",
        label: `${labels.failed}: ${result.error}`,
        detail: null,
        next: null,
      });
      return result;
    }
    if (kind === "review" && !result?.approval) {
      settle(feed, {
        ...base,
        status: "failed",
        label: `${labels.failed}: no approval was prepared`,
        detail: null,
        next: null,
      });
      return result;
    }
    if (kind === "review") {
      settle(feed, {
        ...base,
        status: "waiting",
        label: labels.done,
        detail: "Approve it in the thread. Nothing is created until you do.",
        next: null,
      });
      return result;
    }
    settle(feed, { ...base, status: "done", label: labels.done, detail: null, next: null });
    return result;
  }
  if (outcome.state === "unresolved") {
    settle(feed, {
      kind,
      status: "unknown",
      label: labels.unknown,
      detail: "The connection dropped before it answered. Check before trying again.",
      commandId: outcome.commandId,
      next: "check",
      labels,
    });
    return null;
  }
  const error = outcome.state === "failed" ? outcome.error : outcome;
  settle(feed, {
    kind,
    status: "failed",
    label: `${labels.failed}: ${error.message}`,
    detail: null,
    commandId: outcome.state === "failed" ? outcome.commandId : null,
    next: null,
  });
  return null;
}

/**
 * `workspace.git_action push` with the branch, push URL and upstream the
 * confirmation showed, and the thread revision it was read at: if any of
 * them moved, the server refuses.
 */
export async function push(
  feed: WorkspaceFeed,
  plan: PushPlan,
  thread: ThreadSummary,
): Promise<void> {
  // The server pushes the local branch to the same name on the remote.
  const target = `${plan.branch} to ${plan.remote.name}/${plan.branch}`;
  if (!begin(feed, "push", `Pushing ${target}`, null)) return;
  const request: GitActionRequest = {
    action: "push",
    remote: plan.remote.name,
    expected_branch: plan.branch,
    expected_remote_url: plan.remote.push_url,
    expected_upstream: plan.upstream,
  };
  const outcome = await mutate(
    feed,
    { command: "workspace.git_action", thread_id: feed.threadId, request },
    thread.revision,
  );
  gitActionSettled(feed, "push", outcome, {
    done: `Pushed ${target}`,
    failed: "Push failed",
    unknown: "Push outcome unknown",
  });
  await feed.readGit(true);
}

export interface ReviewRequest {
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly draft: boolean;
  readonly publish: boolean;
  readonly head: { readonly name: string; readonly push_url: string };
  readonly target: RepositoryIdentity;
  readonly branch: string;
  readonly upstream: string | null;
}

/**
 * Prepares a review (`workspace.git_action create_change`). The server
 * answers with an approval to decide in the thread, never a created review:
 * nothing reaches the forge until that approval is decided and dispatched.
 * Resolves true when the approval is waiting.
 */
export async function requestReview(
  feed: WorkspaceFeed,
  review: ReviewRequest,
  thread: ThreadSummary,
): Promise<{ readonly prepared: boolean; readonly error: string | null }> {
  const noun = review.target.forge === "github" ? "pull request" : "merge request";
  if (
    !begin(feed, "review", `Requesting approval for a ${review.draft ? "draft " : ""}${noun}`, null)
  )
    return { prepared: false, error: "Another Git action is running." };
  const request: GitActionRequest = {
    action: "create_change",
    remote: review.head.name,
    target: review.target,
    base: review.base,
    title: review.title,
    body: review.body,
    draft: review.draft,
    publish: review.publish,
    expected_branch: review.branch,
    expected_remote_url: review.head.push_url,
    expected_upstream: review.upstream,
  };
  const outcome = await mutate(
    feed,
    { command: "workspace.git_action", thread_id: feed.threadId, request },
    thread.revision,
  );
  const result = gitActionSettled(feed, "review", outcome, {
    done: `Waiting for approval to open the ${noun}`,
    failed: "Review not requested",
    unknown: "Review request outcome unknown",
  });
  await feed.readGit(true);
  const state = feed.action.get();
  if (state?.status === "waiting" && result?.approval) return { prepared: true, error: null };
  return {
    prepared: false,
    error: state?.status === "failed" || state?.status === "unknown" ? state.label : null,
  };
}

/** `threads.refresh_remote`: fetches and re-reads the thread's linked reviews. */
export async function refreshReviews(feed: WorkspaceFeed): Promise<void> {
  if (!begin(feed, "refresh", "Refreshing linked reviews", null)) return;
  const outcome = await mutate(
    feed,
    { command: "threads.refresh_remote", thread_id: feed.threadId },
    null,
  );
  gitActionSettled(feed, "refresh", outcome, {
    done: "Refreshed linked reviews",
    failed: "Couldn't refresh linked reviews",
    unknown: "Refresh outcome unknown",
  });
}

/** `threads.unlink_change` at the revision the list was read at. */
export async function unlinkReview(
  feed: WorkspaceFeed,
  change: ChangeRequest,
  thread: ThreadSummary,
): Promise<void> {
  const reference = reviewReference(change);
  if (!begin(feed, "unlink", `Unlinking ${reference}`, null)) return;
  const outcome = await mutate(
    feed,
    {
      command: "threads.unlink_change",
      thread_id: feed.threadId,
      forge: change.forge,
      host: change.host,
      repository: change.repository,
      number: change.number,
    },
    thread.revision,
  );
  gitActionSettled(feed, "unlink", outcome, {
    done: `Unlinked ${reference}`,
    failed: `Couldn't unlink ${reference}`,
    unknown: "Unlink outcome unknown",
  });
}
