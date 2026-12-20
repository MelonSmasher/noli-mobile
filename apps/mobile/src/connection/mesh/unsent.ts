import { countIssueCommentDraftsEnvironment } from "@noli/client-runtime/state/issues";
import type { EnvironmentId } from "@noli/contracts";
import * as Effect from "effect/Effect";
import { msg, part, plural } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { flattenQueuedThreadMessages, threadOutboxManager } from "../../state/thread-outbox";
import { mobileThreadTriageOutboxStore } from "../../state/thread-triage-outbox-storage";
import {
  type ComposerDraft,
  composerDraftsAtom,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";

/** What removing a set of environments deletes that never reached their machines. */
export interface UnsentCounts {
  readonly drafts: number;
  /** Queued messages, and settles and snoozes taken offline. */
  readonly outbox: number;
}

export interface UnsentSources {
  readonly queued: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  readonly triage: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
  /** An environment's issue-comment drafts with text to post: its removal deletes them too. */
  readonly issueComments: (environmentId: EnvironmentId) => number;
  /** An environment's pull-request review drafts with something to send, as for comments. */
  readonly reviewDrafts: (environmentId: EnvironmentId) => number;
}

// A queued new task keeps its editor draft under this prefix; its outbox message counts for it.
const PENDING_TASK_DRAFT = "pending-task:";

/**
 * Counts what `EnvironmentOwnedDataCleanup` would delete for these environments: the drafts it
 * matches as `removeComposerDraftsForEnvironment` does, when they hold words or attachments, its
 * issue-comment and review drafts, and both outboxes. A draft holding only a model or mode
 * choice, or only whitespace, is no unsent message.
 */
export function countUnsent(
  sources: UnsentSources,
  environmentIds: Iterable<EnvironmentId>,
): UnsentCounts {
  const ids = new Set(environmentIds);
  if (ids.size === 0) return { drafts: 0, outbox: 0 };
  const prefixes = [...ids].map((environmentId) => `${environmentId}:`);
  const drafts =
    Object.entries(sources.drafts).filter(
      ([key, draft]) =>
        !key.startsWith(PENDING_TASK_DRAFT) &&
        (draft.text.trim().length > 0 || draft.attachments.length > 0) &&
        (prefixes.some((prefix) => key.startsWith(prefix)) ||
          (draft.project !== undefined && ids.has(draft.project.environmentId))),
    ).length +
    [...ids].reduce(
      (sum, environmentId) =>
        sum + sources.issueComments(environmentId) + sources.reviewDrafts(environmentId),
      0,
    );
  const outbox =
    sources.queued.filter((message) => ids.has(message.environmentId)).length +
    sources.triage.filter((entry) => ids.has(entry.environmentId)).length;
  return { drafts, outbox };
}

/** Each environment's review drafts; rejects when they could not be read. */
async function reviewDraftCounts(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Promise<ReadonlyMap<EnvironmentId, number>> {
  if (environmentIds.length === 0) return new Map();
  // Loaded when used, as the cleanup loads it: the review drafts' module reaches the connection
  // runtime.
  const { countPullRequestReviewDraftsEnvironment } =
    await import("../../features/pull-requests/usePullRequestReviewDraft");
  return new Map(
    await Promise.all(
      environmentIds.map(
        async (environmentId) =>
          [environmentId, await countPullRequestReviewDraftsEnvironment(environmentId)] as const,
      ),
    ),
  );
}

/** The counts as stored now, or null when a store could not be read. */
export async function readUnsentCounts(
  environmentIds: Iterable<EnvironmentId>,
): Promise<UnsentCounts | null> {
  try {
    const ids = [...new Set(environmentIds)];
    const [loaded, , triage, reviews] = await Promise.all([
      threadOutboxManager.load(),
      waitForComposerDraftsLoaded(),
      Effect.runPromise(mobileThreadTriageOutboxStore.update((stored) => stored)),
      reviewDraftCounts(ids),
    ]);
    // A partial outbox load would undercount what goes.
    if (!loaded) return null;
    return countUnsent(
      {
        queued: flattenQueuedThreadMessages(
          appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
        ),
        drafts: appAtomRegistry.get(composerDraftsAtom),
        triage,
        issueComments: (environmentId) =>
          countIssueCommentDraftsEnvironment(appAtomRegistry, environmentId),
        reviewDrafts: (environmentId) => {
          const count = reviews.get(environmentId);
          // Never read as none: an environment not counted makes the whole count unknown.
          if (count === undefined) throw new Error("Review drafts were not counted.");
          return count;
        },
      },
      ids,
    );
  } catch {
    return null;
  }
}

/** One sentence on what a destructive step deletes that was never sent, for its confirmation. */
export function unsentSummary(counts: UnsentCounts | null, resolve: MessageResolver = m): string {
  if (counts === null) {
    return resolve(
      msg(
        "The unsent drafts and outbox items could not be counted. Any there are will be deleted too.",
      ),
    );
  }
  const { drafts, outbox } = counts;
  // Each message spells its plurals out, so the catalog's extractor reads them without types.
  if (drafts > 0 && outbox > 0) {
    return resolve(
      msg`This deletes ${plural(
        { drafts },
        {
          one: part`${{ drafts }} unsent draft`,
          other: part`${{ drafts }} unsent drafts`,
        },
      )} and ${plural(
        { outbox },
        {
          one: part`${{ outbox }} outbox item`,
          other: part`${{ outbox }} outbox items`,
        },
      )}.`,
    );
  }
  if (drafts > 0) {
    return resolve(
      msg`This deletes ${plural(
        { drafts },
        {
          one: part`${{ drafts }} unsent draft`,
          other: part`${{ drafts }} unsent drafts`,
        },
      )}.`,
    );
  }
  if (outbox > 0) {
    return resolve(
      msg`This deletes ${plural(
        { outbox },
        {
          one: part`${{ outbox }} outbox item`,
          other: part`${{ outbox }} outbox items`,
        },
      )}.`,
    );
  }
  return resolve(msg("No unsent drafts or outbox items are deleted."));
}
