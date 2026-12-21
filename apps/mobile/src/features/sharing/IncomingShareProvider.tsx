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
import {
  interruptedShareToReport,
  nextQueueReadAfter,
  planShareQueue,
  queuedShareCountFor,
  type LeftOutShareItem,
  type QueueRead,
} from "./share-queue-manifest";
import { trackShareFileReads, type ShareFileReads } from "./queued-share-reads";
import { queuedShareFailures } from "./queued-share-failures";
import { IncomingShareInbox } from "./incoming-share-inbox";
import {
  persistComposerAttachmentFile,
  removePersistedComposerAttachmentFile,
  removeTemporaryPhoto,
} from "../../lib/composerImages";
import { renderPhotoIfDecodable } from "../../lib/composerImageFit";
import { subscribeAppReturn } from "../../lib/appState";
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
  holdsIncomingShares,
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
  /** Its folder in the queue. */
  readonly folder: string;
  /** Its files' names, to say which share failed. */
  readonly names: ReadonlyArray<string>;
  readonly leftOut: ReadonlyArray<LeftOutShareItem>;
  readonly expectedBytes: Readonly<Record<string, number>>;
  /** Its draft is stored: a kill from here on is not an interrupted import. */
  readonly imported: () => void;
  /** Its import failed: a second refresh for the same return to Noli leaves it alone. */
  readonly failed: () => void;
  readonly delete: () => void;
} | null = null;

/** After this many import attempts a share is parked: tried again only at launch or on Retry. */
const QUEUED_SHARE_ATTEMPTS = 3;
const ATTEMPTS_FILE = ".import-attempts";
/** Present while a share's import runs; left behind, the import was interrupted. */
const IMPORTING_FILE = ".importing";
/** The share folder whose import this run is doing, if any. */
let importingFolder: string | null = null;
/** A share that failed this recently is left alone by an automatic read: the same return to Noli. */
const SHARE_RETURN_SETTLE_MS = 2_000;
/** Import attempts and failures in this run, behind each share's counter file. */
const shareFailures = queuedShareFailures(SHARE_RETURN_SETTLE_MS);
/**
 * Which shares the next read of the queue may import: parked ones too at launch, and only the
 * failed one on the user's Retry of it.
 */
let nextQueueRead: QueueRead = { includeParked: true };

/** Errors for a queued share kept after a failed import, with its folder and how to discard it. */
const keptShares = new WeakMap<Error, { readonly folder: string; readonly discard: () => void }>();

function queuedShareKept(
  share: {
    readonly folder: string;
    readonly names: ReadonlyArray<string>;
    readonly delete: () => void;
  },
  cause: unknown,
): Error {
  // Named, so the user knows which share Discard would delete.
  const names = share.names.join(", ");
  const error = new Error(
    names === ""
      ? m(msg("The shared files could not be saved. The share is kept; try again."))
      : m(msg`Noli could not import ${{ names }}. The share is kept; try again.`),
    { cause },
  );
  keptShares.set(error, { folder: share.folder, discard: share.delete });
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

/** Import attempts a share's counter file records; one that cannot be read records none. */
function countedAttempts(file: { readonly exists: boolean; textSync(): string }): number {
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
function planQueue(read: QueueRead) {
  const { Directory, File, Paths } =
    require("expo-file-system") as typeof import("expo-file-system");
  const queue = sharesQueue();
  if (!queue?.exists) return { next: null, waiting: 0, parked: 0, interrupted: null };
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
            share &&
            shareFailures.count(entry.name, countedAttempts(new File(directory, ATTEMPTS_FILE))) >=
              QUEUED_SHARE_ATTEMPTS,
          settling: share && shareFailures.settling(entry.name),
          interrupted:
            share && entry.name !== importingFolder && new File(directory, IMPORTING_FILE).exists,
        },
      };
    });
  const plan = planShareQueue(
    folders.map(({ folder }) => folder),
    Date.now(),
    (name) => folders.find(({ folder }) => folder.name === name)!.directory.uri,
    read,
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
    parked: plan.parked,
    interrupted:
      plan.interrupted === null
        ? null
        : {
            ...plan.interrupted,
            directory: folders.find(({ folder }) => folder.name === plan.interrupted!.folder)!
              .directory,
          },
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
  const read = nextQueueRead;
  const plan = planQueue(read);
  nextQueueRead = nextQueueReadAfter(read, plan);
  const { next } = plan;
  const interrupted = interruptedShareToReport(read, plan);
  if (interrupted !== null) {
    nextQueueRead = { includeParked: false };
    throw queuedShareKept(
      {
        folder: interrupted.folder,
        names: shareNames(interrupted.share),
        delete: () => {
          interrupted.directory.delete();
          shareFailures.forget(interrupted.folder);
        },
      },
      new Error("A queued share's last import did not finish."),
    );
  }
  if (next === null) return [];
  const { directory, folder, share } = next;
  if (share.payloads.length === 0) {
    // Nothing in it could be copied: say so, and drop it so it never holds the queue back.
    directory.delete();
    throw new Error(leftOutMessage(share.leftOut));
  }
  const { File } = require("expo-file-system") as typeof import("expo-file-system");
  // Marked and counted before its files are read: if the import ends the app (out of memory on a
  // large file), the next launch reports the share instead of trying it again.
  const importingFile = new File(directory, IMPORTING_FILE);
  try {
    if (!importingFile.exists) importingFile.create();
  } catch (error) {
    console.warn("[incoming-share] could not mark a queued share's import", error);
  }
  importingFolder = folder;
  const endImport = () => {
    if (importingFolder === folder) importingFolder = null;
    try {
      if (importingFile.exists) importingFile.delete();
    } catch (error) {
      console.warn("[incoming-share] could not end a queued share's import", error);
    }
  };
  const attemptsFile = new File(directory, ATTEMPTS_FILE);
  const attempts = shareFailures.take(folder, countedAttempts(attemptsFile));
  try {
    if (!attemptsFile.exists) attemptsFile.create();
    attemptsFile.writeSync(String(attempts));
  } catch (error) {
    console.warn("[incoming-share] could not count an import attempt", error);
  }
  queuedShare = {
    id: share.id,
    folder,
    names: shareNames(share),
    leftOut: share.leftOut,
    expectedBytes: share.expectedBytes,
    imported: endImport,
    failed: () => {
      shareFailures.failed(folder);
      endImport();
    },
    delete: () => {
      directory.delete();
      shareFailures.forget(folder);
      if (importingFolder === folder) importingFolder = null;
    },
  };
  return share.payloads;
}

/** A share's files' names, to say which share failed. */
function shareNames(share: { readonly payloads: ReadonlyArray<SharePayload> }): string[] {
  return share.payloads.flatMap((payload) => {
    const name = (payload as { readonly originalName?: string | null }).originalName;
    return typeof name === "string" && name !== "" ? [name] : [];
  });
}

function leftOutMessage(leftOut: ReadonlyArray<LeftOutShareItem>): string {
  const names = leftOut.map((item) => item.name).join(", ");
  return names === ""
    ? m(msg("The shared content is not supported by the composer."))
    : m(msg`Noli could not keep ${{ names }}: it is too large or could not be read.`);
}

function clearQueuedShare(): void {
  const share = queuedShare;
  if (share === null) return;
  // Held until its folder is gone, so a failed delete is settled with the refresh.
  share.delete();
  queuedShare = null;
  tookQueuedShare = true;
}

/** Whether this refresh imported a queued share (and deleted its folder). */
let tookQueuedShare = false;

/** Ends this refresh's import: a share still held here did not import, and stays queued. */
function settleQueuedImport(): void {
  const share = queuedShare;
  queuedShare = null;
  share?.failed();
}

/** Shares the next read of the queue can take: those waiting, and parked ones while a launch may. */
function queuedShareCount(): number {
  return queuedShareCountFor(nextQueueRead, planQueue({ includeParked: false }));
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

/**
 * Deletes expo-sharing's copies an earlier process left on Android. Only the folder, never the
 * handoff (clearSharedPayloads would drop a share that arrives meanwhile); a new share's copies
 * are written later, when the inbox resolves it in its queue.
 */
async function removeStaleShareCopies(): Promise<void> {
  const { Directory, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.cache, "expo-sharing");
  if (directory.exists) directory.delete();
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
  // A kill before acknowledgement leaves Android's copies until the next share (issue #81).
  clearStaleNativeFiles: Platform.OS === "android" ? removeStaleShareCopies : undefined,
  buildDraft: async ({ payloads, id, createdAt }) => {
    const cleanupUris = new Set<string>();
    const persistedUris = new Set<string>();
    const share = Platform.OS === "ios" ? queuedShare : null;
    const fileReads: ShareFileReads = {
      readBase64,
      readSize: readFileSize,
      renderJpeg: renderPhotoIfDecodable,
      persistFile: async (uri, name) => {
        const persistedUri = await persistComposerAttachmentFile(
          uri,
          name,
          PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        );
        persistedUris.add(persistedUri);
        return persistedUri;
      },
    };
    // On iOS a read or save that fails keeps the queued share, to be tried again whole.
    const tracked = share === null ? null : trackShareFileReads(fileReads, share.expectedBytes);
    const reads = tracked?.reads ?? fileReads;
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
        ...reads,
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
    if (share !== null && tracked !== null && tracked.failures.length > 0) {
      // A queued share is kept whole until it imports whole: a file that could not be read or
      // saved (a full disk, a locked device) is tried again with the rest, never dropped. After a
      // few failures it is parked, tried again only at launch or on Retry, until the user
      // discards it.
      await rollback();
      throw queuedShareKept(share, tracked.failures[0]);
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
        // The draft is stored: from here a kill leaves the share to the replay, not a report.
        share?.imported();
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
  const kept = cause instanceof Error ? keptShares.get(cause) : undefined;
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
      ...(kept !== undefined
        ? [
            {
              text: m(msg("Discard share")),
              style: "destructive" as const,
              onPress: () => {
                closed();
                try {
                  kept.discard();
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
          // The share that failed, parked or not; with none kept, every share, parked too.
          nextQueueRead =
            kept === undefined
              ? { includeParked: true }
              : { includeParked: nextQueueRead.includeParked, only: kept.folder };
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
  tookQueuedShare = false;
  try {
    publish(await incomingShareInbox.refresh({ ingestNative: enabled }));
    settleQueuedImport();
    // The extension may have queued several shares; each refresh takes one, and the next runs
    // only if this one took one off the queue (so the chain ends) and another can be taken.
    if (enabled && Platform.OS === "ios" && tookQueuedShare && queuedShareCount() > 0) {
      void refreshIncomingShares();
    }
  } catch (cause) {
    settleQueuedImport();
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
  if (!state || holdsIncomingShares(state.routes)) return;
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
  void refreshIncomingShares();
  if (!receiveSharingEnabled()) return () => {};
  // A return from the background, not a passing inactive state (Control Center, a Face ID sheet):
  // each refresh tries a kept share again and counts an attempt.
  const unsubscribeActive = subscribeAppReturn(() => {
    void refreshIncomingShares();
  });
  if (Platform.OS !== "ios") return unsubscribeActive;
  // The extension opens `<scheme>://share`. Coming back from it refreshes on the return to the
  // foreground; with Noli already active (Split View on an iPad) none follows, so the link itself
  // reads the queue. A return that brings both refreshes twice; a share that failed in the first
  // is left alone by the second (`SHARE_RETURN_SETTLE_MS`).
  const scheme = Constants.expoConfig?.scheme;
  const schemes = Array.isArray(scheme) ? scheme : scheme === undefined ? [] : [scheme];
  const links = Linking.addEventListener("url", ({ url }) => {
    if (schemes.some((name) => url.replace(/\/+$/, "") === `${name}://share`)) {
      void refreshIncomingShares();
    }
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
