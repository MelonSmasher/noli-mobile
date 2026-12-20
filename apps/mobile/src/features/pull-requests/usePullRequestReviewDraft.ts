import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react-native";
import { useEffect } from "react";
import { AppState } from "react-native";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { appAtomRegistry } from "../../state/atom-registry";
import { protectedDocuments } from "../../persistence/protected-documents";
import { SerializedAsyncQueue } from "../../lib/serialized-async-queue";
import {
  EMPTY_REVIEW_DRAFT,
  ReviewDraftDocument,
  pullRequestReviewKey,
  type ReviewDraft,
} from "@noli/client-runtime/pull-request-review-drafts";
import type { PullRequestParams } from "./usePullRequestDiff";
import { countReviewDraftsEnvironment, reviewDraftEnvironment } from "./review-drafts-environment";
import { m } from "../../i18n/messages";

const state = Atom.make<{
  drafts: Record<string, ReviewDraft>;
  ready: boolean;
  error: string | null;
}>({ drafts: {}, ready: false, error: null }).pipe(Atom.keepAlive);
const decodeDocument = Schema.decodeUnknownSync(ReviewDraftDocument);
const queue = new SerializedAsyncQueue();
let loading: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let savedDrafts: Record<string, ReviewDraft> | null = null;
/** Review drafts are a document in the client database, which is encrypted. */
const DRAFTS_DOCUMENT = "pull-request-drafts/drafts.json";
function load() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const raw = await protectedDocuments().read(DRAFTS_DOCUMENT);
      const drafts = raw !== null ? decodeDocument(JSON.parse(raw)).drafts : {};
      savedDrafts = drafts;
      appAtomRegistry.set(state, { drafts, ready: true, error: null });
    } catch {
      appAtomRegistry.set(state, {
        ...appAtomRegistry.get(state),
        error: m(msg("Could not restore review drafts. Reopen this screen to retry.")),
      });
      loading = null;
    }
  })();
  return loading;
}
async function persist() {
  if (timer) clearTimeout(timer);
  timer = null;
  return queue.run(async () => {
    const current = appAtomRegistry.get(state);
    if (!current.ready) return false;
    if (current.drafts === savedDrafts) return true;
    try {
      const drafts = Object.fromEntries(
        Object.entries(current.drafts).filter(
          ([, draft]) => draft.summary || draft.comment || draft.comments.length,
        ),
      );
      await protectedDocuments().write(DRAFTS_DOCUMENT, JSON.stringify({ version: 1, drafts }));
      savedDrafts = current.drafts;
      if (appAtomRegistry.get(state).error)
        appAtomRegistry.set(state, { ...appAtomRegistry.get(state), error: null });
      return true;
    } catch {
      appAtomRegistry.set(state, {
        ...appAtomRegistry.get(state),
        error: m(msg("Drafts are kept in this session, but could not be saved on this device.")),
      });
      return false;
    }
  });
}
/**
 * Deletes the review drafts of a removed environment (each draft's key starts with its
 * environment). Rejects when they could not be saved without them, so the cleanup is retried.
 */
export async function clearPullRequestReviewDraftsEnvironment(
  environmentId: string,
): Promise<void> {
  await load();
  const current = appAtomRegistry.get(state);
  if (!current.ready) throw new Error("Review drafts could not be loaded.");
  const drafts = Object.fromEntries(
    Object.entries(current.drafts).filter(([key]) => reviewDraftEnvironment(key) !== environmentId),
  );
  if (Object.keys(drafts).length !== Object.keys(current.drafts).length) {
    appAtomRegistry.set(state, { ...current, drafts });
  }
  // Also when nothing changed now: an earlier clear may have failed to save.
  if (!(await persist())) throw new Error("Review drafts could not be saved.");
}

/**
 * The environment's review drafts with something to send, as its removal would delete them.
 * Rejects when they could not be read, so the count reads as unknown rather than none.
 */
export async function countPullRequestReviewDraftsEnvironment(
  environmentId: string,
): Promise<number> {
  await load();
  const current = appAtomRegistry.get(state);
  if (!current.ready) throw new Error("Review drafts could not be loaded.");
  return countReviewDraftsEnvironment(current.drafts, environmentId);
}

export function usePullRequestReviewDraft(params: PullRequestParams) {
  const snapshot = useAtomValue(state);
  const key = pullRequestReviewKey(params);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- loads review drafts from disk and persists them when AppState leaves active and on unmount
  useEffect(() => {
    void load();
    const listener = AppState.addEventListener("change", (phase) => {
      if (phase !== "active") void persist();
    });
    return () => {
      listener.remove();
      void persist();
    };
  }, []);
  const update = (transform: (current: ReviewDraft) => ReviewDraft) => {
    const current = appAtomRegistry.get(state);
    if (!current.ready) return;
    appAtomRegistry.set(state, {
      ...current,
      drafts: { ...current.drafts, [key]: transform(current.drafts[key] ?? EMPTY_REVIEW_DRAFT) },
    });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void persist(), 200);
  };
  return {
    draft: snapshot.drafts[key] ?? EMPTY_REVIEW_DRAFT,
    ready: snapshot.ready,
    error: snapshot.error,
    update,
    flush: persist,
  };
}
