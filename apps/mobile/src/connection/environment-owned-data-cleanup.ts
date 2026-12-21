import { Persistence } from "@noli/client-runtime/platform";
import { clearIssueCommentDraftsEnvironment } from "@noli/client-runtime/state/issues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { clearKeptDockerLanesEnvironment } from "../features/threads/kept-docker-lanes";
import { protectedDocuments } from "../persistence/protected-documents";
import { appAtomRegistry } from "../state/atom-registry";
import { clearThreadComposerErrorsForEnvironment } from "../state/thread-composer-error";
import { clearThreadOutboxEnvironment } from "../state/thread-outbox-removal";
import { mobileThreadTriageOutboxStore } from "../state/thread-triage-outbox-storage";
import { clearComposerDraftsEnvironment } from "../state/use-composer-drafts";
import { makeOwnedDataCleanup } from "./owned-data-tombstones";

export const ownedDataCleanup = makeOwnedDataCleanup({
  documents: protectedDocuments,
  clears: {
    outbox: clearThreadOutboxEnvironment,
    drafts: clearComposerDraftsEnvironment,
    // Loaded when used: the review drafts' module reaches the connection runtime, which loads this one.
    "review-drafts": async (environmentId) =>
      (
        await import("../features/pull-requests/usePullRequestReviewDraft")
      ).clearPullRequestReviewDraftsEnvironment(environmentId),
    "issue-comment-drafts": async (environmentId) =>
      clearIssueCommentDraftsEnvironment(appAtomRegistry, environmentId),
    "composer-errors": async (environmentId) =>
      clearThreadComposerErrorsForEnvironment(environmentId),
    "docker-lanes": async (environmentId) => clearKeptDockerLanesEnvironment(environmentId),
    "triage-outbox": (environmentId) =>
      Effect.runPromise(mobileThreadTriageOutboxStore.clearEnvironment(environmentId)),
  },
  warn: (message, attributes) => console.warn(message, attributes),
});

export const layer = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    // The registry treats this as best effort; a cleanup that does not finish leaves its tombstone.
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(function (environmentId) {
      return Effect.promise(() => ownedDataCleanup.clear(environmentId)).pipe(Effect.asVoid);
    }),
  }),
);
