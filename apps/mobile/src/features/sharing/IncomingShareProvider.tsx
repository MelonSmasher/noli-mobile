import { errorDisplayMessage } from "@noli/client-runtime/errors";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import { EnvironmentId, PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@noli/contracts";
import {
  clearSharedPayloads,
  getResolvedSharedPayloadsAsync,
  getSharedPayloads,
  type ResolvedSharePayload,
  type SharePayload,
} from "expo-sharing";
import { msg } from "gt-react-native";
import { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import { Linking, Platform } from "react-native";
import { CommonActions } from "@react-navigation/native";

import {
  buildIncomingShareDraft,
  isOwnedShareFileUri,
  selectIncomingShareAttachmentsForServer,
  type IncomingShareDestination,
  type IncomingShareDraft,
} from "./incoming-share-model";
import { createIncomingSharePayloadReader } from "./incoming-share-native";
import { planShareQueue, type LeftOutShareItem } from "./share-queue-manifest";
import { IncomingShareInbox } from "./incoming-share-inbox";
import {
  persistComposerAttachmentFile,
  removePersistedComposerAttachmentFile,
  removeTemporaryPhoto,
} from "../../lib/composerImages";
import { subscribeAppActive } from "../../lib/appState";
import { coalescedRun } from "../../lib/coalescedRun";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { isDraftThreadRoute } from "../threads/thread-route-state";
import { makeIncomingShareImports } from "../threads/incomingShareImport";
import { liveNewTaskFlowKeys, newTaskFlowKey } from "../threads/new-task-flow-state";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  scheduleUnusedComposerAttachmentCleanup,
  undoComposerDraftMerge,
} from "../../state/use-composer-drafts";
import {
  EMPTY_INCOMING_SHARE_PRESENTATION_STATE,
  transitionIncomingSharePresentation,
} from "./incoming-share-presentation";
import {
  loadIncomingShareDrafts,
  removeIncomingShareDraft,
  writeIncomingShareDraft,
} from "./incoming-share-storage";

function receiveSharingEnabled(): boolean {
  if (Platform.OS === "android") {
    return true;
  }
  if (Platform.OS !== "ios") {
    return false;
  }
  return Constants.expoConfig?.extra?.iosPersonalTeamBuild !== true;
}

const getIncomingSharePayloads = createIncomingSharePayloadReader({
  platform: Platform.OS,
  readPayloads: getSharedPayloads,
});

// iOS: Noli's share extension queues each share in Shares-v2/ in the App Group
// (plugins/share-extension/ShareIntoViewController.swift), read here oldest first. Its folder goes
// only once the share is stored in the encrypted database (the inbox clears after its write), and
// otherwise only when the user discards it.
let queuedShare: {
  readonly id: string;
  readonly leftOut: ReadonlyArray<LeftOutShareItem>;
  readonly expectedBytes: Readonly<Record<string, number>>;
  readonly recordAttempt: () => void;
  readonly delete: () => void;
} | null = null;

/** After this many failed imports a share is parked: tried again only at launch or on Retry. */
const QUEUED_SHARE_ATTEMPTS = 3;
const ATTEMPTS_FILE = ".import-attempts";
/** The next read of the queue includes parked shares (at launch, and on the user's Retry). */
let includeParkedShares = true;

/** A share link this soon after a refresh on launch or foreground is the same return to Noli. */
const SHARE_LINK_SETTLE_MS = 2_000;

/** Errors for a queued share kept after a failed import, with how to discard it. */
const keptShares = new WeakMap<Error, () => void>();

function queuedShareKept(discard: () => void, cause: unknown): Error {
  const error = new Error(
    m(msg("The shared files could not be saved. The share is kept; try again.")),
    { cause },
  );
  keptShares.set(error, discard);
  return error;
}

function sharesQueue() {
  const { Directory, Paths } = require("expo-file-system") as typeof import("expo-file-system");
  // This build's own group (`group.<bundle id>`, as the extension and the wipe use), not merely the
  // first one: an App Group added for something else must not hide the queue.
  const containers = Paths.appleSharedContainers ?? {};
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier;
  const container = bundleId === undefined ? undefined : containers[`group.${bundleId}`];
  return container ? new Directory(container, "Shares-v2") : null;
}

/** Failed imports of a share so far; a counter that cannot be read counts as none. */
function importAttempts(file: { readonly exists: boolean; textSync(): string }): number {
  try {
    return file.exists ? Number(file.textSync()) || 0 : 0;
  } catch {
    return 0;
  }
}

/**
 * The queue's folders and what to do with them. Asked of the file system: iOS lists a folder as a
 * File, by its URL's form. Deletes what a killed extension left and unreadable shares past their
 * keep on the way.
 */
function planQueue(includeParked: boolean) {
  const { Directory, File, Paths } =
    require("expo-file-system") as typeof import("expo-file-system");
  const queue = sharesQueue();
  if (!queue?.exists) return { next: null, waiting: 0 };
  const folders = queue
    .list()
    .filter((entry) => Paths.info(entry.uri).isDirectory === true)
    .map((entry) => {
      const directory = new Directory(entry.uri);
      const share = !entry.name.startsWith(".");
      return {
        directory,
        folder: {
          name: entry.name,
          modifiedMs: directory.info().modificationTime ?? Date.now(),
          manifest: share ? manifestText(new File(directory, "manifest.json")) : null,
          parked:
            share && importAttempts(new File(directory, ATTEMPTS_FILE)) >= QUEUED_SHARE_ATTEMPTS,
        },
      };
    });
  const plan = planShareQueue(
    folders.map(({ folder }) => folder),
    Date.now(),
    (name) => folders.find(({ folder }) => folder.name === name)!.directory.uri,
    { includeParked },
  );
  for (const name of plan.remove) {
    try {
      folders.find(({ folder }) => folder.name === name)?.directory.delete();
    } catch (error) {
      console.warn("[incoming-share] could not remove an abandoned queued share", error);
    }
  }
  const next = plan.next;
  return {
    next:
      next === null
        ? null
        : {
            ...next,
            directory: folders.find(({ folder }) => folder.name === next.folder)!.directory,
          },
    waiting: plan.waiting,
  };
}

/**
 * A share's manifest: null when there is none yet, and "" (read as unreadable, so kept for a while
 * and skipped) when it is there but cannot be read.
 */
function manifestText(manifest: { readonly exists: boolean; textSync(): string }): string | null {
  try {
    return manifest.exists ? manifest.textSync() : null;
  } catch (error) {
    console.warn("[incoming-share] could not read a queued share's manifest", error);
    return "";
  }
}

function getQueuedShare(): ReadonlyArray<SharePayload> {
  queuedShare = null;
  const includeParked = includeParkedShares;
  includeParkedShares = false;
  const { next } = planQueue(includeParked);
  if (next === null) return [];
  const { directory, share } = next;
  if (share.payloads.length === 0) {
    // Nothing in it could be copied: say so, and drop it so it never holds the queue back.
    directory.delete();
    throw new Error(leftOutMessage(share.leftOut));
  }
  const { File } = require("expo-file-system") as typeof import("expo-file-system");
  const attemptsFile = new File(directory, ATTEMPTS_FILE);
  queuedShare = {
    id: share.id,
    leftOut: share.leftOut,
    expectedBytes: share.expectedBytes,
    recordAttempt: () => {
      try {
        if (!attemptsFile.exists) attemptsFile.create();
        attemptsFile.writeSync(String(importAttempts(attemptsFile) + 1));
      } catch (error) {
        console.warn("[incoming-share] could not count a failed import", error);
      }
    },
    delete: () => directory.delete(),
  };
  return share.payloads;
}

function leftOutMessage(leftOut: ReadonlyArray<LeftOutShareItem>): string {
  const names = leftOut.map((item) => item.name).join(", ");
  return names === ""
    ? m(msg("The shared content is not supported by the composer."))
    : m(msg`Noli could not keep ${{ names }}: it is too large or could not be read.`);
}

function clearQueuedShare(): void {
  const share = queuedShare;
  queuedShare = null;
  share?.delete();
}

/** Shares waiting to be imported on their own (not parked). */
function queuedShareCount(): number {
  return planQueue(false).waiting;
}

async function resolvedPayloadsForFiles(): Promise<ReadonlyArray<ResolvedSharePayload>> {
  try {
    return await getResolvedSharedPayloadsAsync();
  } catch (error) {
    // Raw iOS copied file URLs remain usable; Android's File API can read content URIs when resolution fails.
    console.warn("[incoming-share] could not resolve shared file metadata", error);
    return [];
  }
}

async function incomingShareIdForPayloads(payloads: ReadonlyArray<SharePayload>): Promise<string> {
  const fingerprint = JSON.stringify(
    payloads.map((payload) => ({
      shareType: payload.shareType,
      mimeType: payload.mimeType ?? null,
      value: payload.value,
    })),
  );
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, fingerprint);
  return `share-${digest}`;
}

async function readBase64(uri: string): Promise<string> {
  const { File } = await import("expo-file-system");
  return new File(uri).base64();
}

async function readFileSize(uri: string): Promise<number | null> {
  const { File } = await import("expo-file-system");
  return new File(uri).size ?? null;
}

/** Deletes a shared file only if this app owns it, never a sender's original. */
async function removeOwnedFile(uri: string): Promise<void> {
  if (!uri.startsWith("file:")) {
    return;
  }
  try {
    const { File, Paths } = await import("expo-file-system");
    // Delete only app-owned files; iOS open-in-place shares can reference the sender's original.
    const owned = isOwnedShareFileUri(uri, {
      platform: Platform.OS,
      cacheUri: Paths.cache.uri,
      otherRootUris: [
        Paths.document.uri,
        ...Object.values(Paths.appleSharedContainers ?? {}).map((directory) => directory.uri),
      ],
    });
    if (!owned) {
      return;
    }
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch (error) {
    console.warn("[incoming-share] could not remove temporary shared file", error);
  }
}

async function removeReplayedPayloadFiles(payloads: ReadonlyArray<SharePayload>): Promise<void> {
  const uris = new Set<string>();
  for (const payload of payloads) {
    if (["image", "file", "audio", "video"].includes(payload.shareType)) {
      uris.add(payload.value);
    }
  }
  if (uris.size === 0) {
    return;
  }
  const resolvedPayloads = payloads.some((payload) =>
    ["file", "audio", "video"].includes(payload.shareType),
  )
    ? []
    : await resolvedPayloadsForFiles();
  for (const payload of resolvedPayloads) {
    if (["image", "file", "audio", "video"].includes(payload.shareType) && payload.contentUri) {
      uris.add(payload.contentUri);
    }
  }
  await Promise.all([...uris].map((uri) => removeOwnedFile(uri)));
}

// Share the queue across remounts so lifecycle notifications cannot ingest one handoff twice.
const incomingShareInbox = new IncomingShareInbox({
  loadDrafts: loadIncomingShareDrafts,
  writeDraft: writeIncomingShareDraft,
  removeDraft: removeIncomingShareDraft,
  getPayloads: Platform.OS === "ios" ? getQueuedShare : getIncomingSharePayloads,
  clearPayloads: Platform.OS === "ios" ? clearQueuedShare : clearSharedPayloads,
  buildDraft: async ({ payloads, id, createdAt }) => {
    const cleanupUris = new Set<string>();
    const persistedUris = new Set<string>();
    // Reads and saves that failed. On iOS the queued share is kept and tried again whole.
    const failures: unknown[] = [];
    const share = Platform.OS === "ios" ? queuedShare : null;
    // expo-file-system reports a size it cannot read as 0, and the model would drop the file as
    // empty: a file the extension copied with bytes in it that reads as empty is a failed read.
    const expectNonEmpty = (uri: string, empty: boolean) => {
      if (empty && (share?.expectedBytes[uri] ?? 0) > 0) {
        throw new Error(`A queued shared file read as empty: ${uri.split("/").pop() ?? ""}`);
      }
    };
    const tracked =
      <Args extends unknown[], Result>(read: (...args: Args) => Promise<Result>) =>
      async (...args: Args): Promise<Result> => {
        try {
          return await read(...args);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      };
    const hasGenericFilePayload = payloads.some((payload) =>
      ["file", "audio", "video"].includes(payload.shareType),
    );
    const resolvedPayloads =
      !hasGenericFilePayload && payloads.some((payload) => payload.shareType === "image")
        ? await resolvedPayloadsForFiles()
        : [];
    const draft = await buildIncomingShareDraft({
      payloads,
      resolvedPayloads,
      fileReader: {
        readBase64: tracked(async (uri: string) => {
          const base64 = await readBase64(uri);
          expectNonEmpty(uri, base64 === "");
          return base64;
        }),
        persistFile: tracked(async (uri: string, name: string) => {
          const persistedUri = await persistComposerAttachmentFile(
            uri,
            name,
            PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          );
          persistedUris.add(persistedUri);
          return persistedUri;
        }),
        readSize: tracked(async (uri: string) => {
          const size = await readFileSize(uri);
          expectNonEmpty(uri, (size ?? 0) === 0);
          return size;
        }),
        removeTemporaryFile: removeTemporaryPhoto,
        removeOwnedFile: (uri) => {
          cleanupUris.add(uri);
        },
      },
      id,
      createdAt,
    });
    const rollback = async () => {
      await Promise.all(
        [...persistedUris].map((uri) => removePersistedComposerAttachmentFile(uri)),
      );
    };
    if (share !== null && failures.length > 0) {
      // A queued share is kept whole until it imports whole: a file that could not be read or
      // saved (a full disk, a locked device) is tried again with the rest, never dropped. After a
      // few failures it is parked, tried again only at launch or on Retry, until the user
      // discards it.
      await rollback();
      share.recordAttempt();
      throw queuedShareKept(share.delete, failures[0]);
    }
    // Items the extension listed but could not copy are named in the draft's warnings.
    const leftOut = Platform.OS === "ios" ? (queuedShare?.leftOut ?? []) : [];
    return {
      draft:
        leftOut.length === 0
          ? draft
          : { ...draft, warnings: [...draft.warnings, leftOutMessage(leftOut)] },
      // An attachment this app saved is deleted with its sealed copy, not only its working copy.
      cleanup: async () => {
        await Promise.all(
          [...cleanupUris].map((uri) =>
            persistedUris.has(uri)
              ? removePersistedComposerAttachmentFile(uri)
              : removeOwnedFile(uri),
          ),
        );
      },
      rollback,
    };
  },
  cleanupReplayedPayloads: removeReplayedPayloadFiles,
  // iOS: the extension's id for the share, so two shares of the same text stay two, and a share
  // imported before a crash is still recognised as the same one.
  idForPayloads: (payloads) =>
    Platform.OS === "ios" && queuedShare !== null
      ? Promise.resolve(`share-ios-${queuedShare.id}`)
      : incomingShareIdForPayloads(payloads),
  now: () => new Date().toISOString(),
  onClearError: (error) => {
    console.warn("[incoming-share] could not acknowledge native payload", error);
  },
  onCleanupError: (error) => {
    console.warn("[incoming-share] could not remove temporary shared file", error);
  },
});

interface IncomingShareSnapshot {
  readonly drafts: ReadonlyArray<IncomingShareDraft>;
  readonly isLoading: boolean;
}

let snapshot: IncomingShareSnapshot = { drafts: [], isLoading: true };
const snapshotListeners = new Set<() => void>();
let presentation = EMPTY_INCOMING_SHARE_PRESENTATION_STATE;

// A share that arrives while a new-task draft is on screen goes into that draft, by its flow key.
const handedSharesAtom = Atom.make<Readonly<Record<string, string>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:incoming-share-handed"),
);

/** The share handed to the open draft of `flowKey`, if any. */
export const handedShareIdAtom = Atom.family((flowKey: string) =>
  Atom.make((get) => get(handedSharesAtom)[flowKey] ?? null).pipe(
    Atom.withLabel("mobile:incoming-share-handed:flow"),
  ),
);

export const noHandedShareIdAtom = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile:incoming-share-handed:none"),
);

function isPendingShare(shareId: string | undefined): boolean {
  return shareId !== undefined && snapshot.drafts.some((draft) => draft.id === shareId);
}

/** Hands the oldest pending share to the draft on screen once that draft's own imports finished. */
function handPendingShareToOpenDraft(route: { readonly key: string; readonly params?: object }) {
  const pendingShareId = snapshot.drafts[0]?.id;
  const flowKey = newTaskFlowKey(route);
  if (pendingShareId === undefined || flowKey === undefined) return;
  const draft = (route.params as { draft?: { incomingShareId?: string | string[] } }).draft;
  const routeShareId = Array.isArray(draft?.incomingShareId)
    ? draft.incomingShareId[0]
    : draft?.incomingShareId;
  const handed = appAtomRegistry.get(handedSharesAtom);
  if (isPendingShare(routeShareId) || isPendingShare(handed[flowKey])) return;
  if (Object.values(handed).includes(pendingShareId)) return;
  appAtomRegistry.set(handedSharesAtom, { ...handed, [flowKey]: pendingShareId });
}

function publish(drafts: ReadonlyArray<IncomingShareDraft>) {
  snapshot = { drafts, isLoading: false };
  for (const listener of snapshotListeners) listener();
  presentPendingIncomingShare();
}

function subscribeIncomingShares(onChange: () => void) {
  snapshotListeners.add(onChange);
  return () => {
    snapshotListeners.delete(onChange);
  };
}

function getIncomingShareSnapshot() {
  return snapshot;
}

function reportRefreshFailure(cause: unknown) {
  console.warn(
    "[incoming-share] refresh failed",
    cause,
    cause instanceof Error ? cause.cause : null,
  );
  const error =
    cause instanceof Error ? cause : new Error(m(msg("Could not import shared content.")));
  const discard = cause instanceof Error ? keptShares.get(cause) : undefined;
  // One alert at a time: a return from the extension can fail two refreshes in a row.
  if (refreshFailureShown) return;
  refreshFailureShown = true;
  const closed = () => {
    refreshFailureShown = false;
  };
  Dialog.alert(
    m(msg("Could not import shared content")),
    error.message,
    [
      { text: m(msg("Dismiss")), style: "cancel", onPress: closed },
      ...(discard !== undefined
        ? [
            {
              text: m(msg("Discard share")),
              style: "destructive" as const,
              onPress: () => {
                closed();
                try {
                  discard();
                } catch (discardError) {
                  console.warn("[incoming-share] could not discard a queued share", discardError);
                }
                void refreshIncomingShares();
              },
            },
          ]
        : []),
      {
        text: m(msg("Retry")),
        onPress: () => {
          closed();
          includeParkedShares = true;
          void refreshIncomingShares();
        },
      },
    ],
    { onDismiss: closed },
  );
}
let refreshFailureShown = false;

// A resume while a refresh runs may carry a native handoff that refresh already
// passed, so it queues one more refresh instead of joining the running one.
const refreshIncomingShares = coalescedRun(async () => {
  const enabled = receiveSharingEnabled();
  try {
    const queuedBefore = enabled && Platform.OS === "ios" ? queuedShareCount() : 0;
    publish(await incomingShareInbox.refresh({ ingestNative: enabled }));
    // The extension may have queued several shares; each refresh takes one, and the next runs
    // only if this one took one off the queue.
    if (enabled && Platform.OS === "ios") {
      const waiting = queuedShareCount();
      if (waiting > 0 && waiting < queuedBefore) void refreshIncomingShares();
    }
  } catch (cause) {
    const persisted = await incomingShareInbox.refresh({ ingestNative: false }).catch(() => null);
    publish(persisted ?? snapshot.drafts);
    reportRefreshFailure(cause);
  }
});

/**
 * Opens the oldest pending share as a new-task draft unless the user already
 * dismissed it. Runs whenever the inbox or the root navigation state changes.
 */
export function presentPendingIncomingShare(): void {
  if (!rootNavigationRef.isReady()) return;
  const state = rootNavigationRef.getRootState();
  if (!state) return;
  const route = state.routes[state.index];
  if (route && isDraftThreadRoute(route)) handPendingShareToOpenDraft(route);
  const transition = transitionIncomingSharePresentation(presentation, {
    isShareSheetPresented: isDraftThreadRoute(state.routes[state.index]),
    pendingShareId: snapshot.drafts[0]?.id ?? null,
  });
  presentation = transition.state;
  if (!transition.shareIdToPresent) return;
  rootNavigationRef.dispatch(
    selectWorkspaceDetail({
      name: "Thread",
      params: { draft: { incomingShareId: transition.shareIdToPresent } },
    }),
  );
}

/** App-lifetime: loads the inbox and re-ingests native handoffs on every resume. */
export function startIncomingShareInbox(): () => void {
  let refreshedMs = Date.now();
  void refreshIncomingShares();
  if (!receiveSharingEnabled()) return () => {};
  const unsubscribeActive = subscribeAppActive(() => {
    refreshedMs = Date.now();
    void refreshIncomingShares();
  });
  // The extension opens `<scheme>://share`. Coming back from it already refreshes on the return to
  // the foreground; with Noli already active (Split View on an iPad) none follows, so the link
  // itself reads the queue.
  const scheme = Constants.expoConfig?.scheme;
  const schemes = Array.isArray(scheme) ? scheme : scheme === undefined ? [] : [scheme];
  const links = Linking.addEventListener("url", ({ url }) => {
    const isShare = schemes.some((name) => url.replace(/\/+$/, "") === `${name}://share`);
    if (isShare && Date.now() - refreshedMs > SHARE_LINK_SETTLE_MS) void refreshIncomingShares();
  });
  return () => {
    unsubscribeActive();
    links.remove();
  };
}

async function consumeShare(shareId: string) {
  publish(await incomingShareInbox.consume(shareId));
}

async function reserveShare(shareId: string, destination: IncomingShareDestination) {
  publish(await incomingShareInbox.reserve(shareId, destination));
}

async function releaseShareReservation(
  shareId: string,
  expectedDestination: IncomingShareDestination,
) {
  publish(await incomingShareInbox.releaseReservation(shareId, expectedDestination));
}

/** Moves shares into new-task drafts; see makeIncomingShareImports. */
export const incomingShareImports = makeIncomingShareImports({
  registry: appAtomRegistry,
  getShare: (shareId) => snapshot.drafts.find((draft) => draft.id === shareId) ?? null,
  reserve: reserveShare,
  release: releaseShareReservation,
  consume: consumeShare,
  readDraft: getComposerDraftSnapshot,
  undoMerge: undoComposerDraftMerge,
  mergeIntoDraft: mergeComposerDraftContent,
  selectAttachments: (share, environmentId) =>
    selectIncomingShareAttachmentsForServer({
      attachments: share.attachments,
      serverConfig: appAtomRegistry.get(
        serverEnvironment.configValueAtom(EnvironmentId.make(environmentId)),
      ),
    }),
  releaseUnusedAttachments: scheduleUnusedComposerAttachmentCleanup,
  onWarnings: (warnings) => {
    Dialog.alert(m(msg("Some shared content was skipped")), warnings.join("\n"));
  },
  onImportFailure: (target, error) => {
    Dialog.alert(
      m(msg("Could not import shared content")),
      error instanceof Error
        ? (errorDisplayMessage(error, m) ?? error.message)
        : m(msg("The shared content could not be saved.")),
      [
        {
          text: m(msg("Cancel import")),
          style: "cancel",
          onPress: () => void incomingShareImports.cancel(target),
        },
        { text: m(msg("Retry")), onPress: () => incomingShareImports.retry(target) },
      ],
      { cancelable: false },
    );
  },
  onCancelFailure: (target, error) => {
    Dialog.alert(
      m(msg("Could not cancel import")),
      error instanceof Error
        ? (errorDisplayMessage(error, m) ?? error.message)
        : m(msg("The shared content could not be restored safely.")),
      [
        { text: m(msg("Retry import")), onPress: () => incomingShareImports.retry(target) },
        { text: m(msg("Retry cancel")), onPress: () => void incomingShareImports.cancel(target) },
      ],
      { cancelable: false },
    );
  },
  leave: (target) => {
    rootNavigationRef.dispatch({
      ...CommonActions.goBack(),
      source: target.routeKey,
      target: rootNavigationRef.getRootState()?.key,
    });
  },
});

/** Abandons the share imports of draft routes that left the stack. */
export function pruneIncomingShareImports(state: Parameters<typeof liveNewTaskFlowKeys>[0]) {
  const live = liveNewTaskFlowKeys(state);
  void incomingShareImports.prune(live);
  const handed = appAtomRegistry.get(handedSharesAtom);
  if (Object.keys(handed).some((flowKey) => !live.has(flowKey))) {
    appAtomRegistry.set(
      handedSharesAtom,
      Object.fromEntries(Object.entries(handed).filter(([flowKey]) => live.has(flowKey))),
    );
  }
}

export function useIncomingShare() {
  const { drafts, isLoading } = useSyncExternalStore(
    subscribeIncomingShares,
    getIncomingShareSnapshot,
  );
  return {
    pendingShare: drafts[0] ?? null,
    isLoading,
    getShare: (shareId: string) => drafts.find((draft) => draft.id === shareId) ?? null,
    releaseShareReservation,
  };
}
