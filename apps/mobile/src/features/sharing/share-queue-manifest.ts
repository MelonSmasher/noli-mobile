import type { SharePayload } from "expo-sharing";

/**
 * The share extension's queue (plugins/share-extension/ShareIntoViewController.swift): each share
 * is `Shares-v2/<id>/` in the App Group, with its files and a `manifest.json` written last, so a
 * folder with a manifest is whole. This reads a manifest into the payloads expo-sharing would give,
 * and decides what the app does with each folder.
 */
interface ManifestItem {
  readonly kind?: unknown;
  readonly text?: unknown;
  readonly url?: unknown;
  readonly file?: unknown;
  readonly name?: unknown;
  readonly mimeType?: unknown;
  readonly reason?: unknown;
  readonly bytes?: unknown;
}

/** An item the extension listed but could not copy, such as a file over its size limit. */
export interface LeftOutShareItem {
  readonly name: string;
  readonly reason: string;
}

export interface QueuedShare {
  /** The extension's id for the share, stable across a crash before the app removes it. */
  readonly id: string;
  readonly createdMs: number;
  readonly payloads: ReadonlyArray<SharePayload>;
  readonly leftOut: ReadonlyArray<LeftOutShareItem>;
  /** Each file payload's size as the extension copied it, by its URI: a read of 0 is a failure. */
  readonly expectedBytes: Readonly<Record<string, number>>;
}

const isPlainFileName = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\");

function fileShareType(mimeType: string | undefined): SharePayload["shareType"] {
  if (mimeType?.startsWith("image/")) return "image";
  if (mimeType?.startsWith("video/")) return "video";
  if (mimeType?.startsWith("audio/")) return "audio";
  return "file";
}

/**
 * One queued share, whose folder is `directoryUri` (with a trailing slash or not). Null when the
 * manifest is not one this app reads (corrupt, or from a newer version).
 */
export function readQueuedShare(manifestJson: string, directoryUri: string): QueuedShare | null {
  let manifest: {
    readonly version?: unknown;
    readonly id?: unknown;
    readonly createdMs?: unknown;
    readonly items?: unknown;
  };
  try {
    manifest = JSON.parse(manifestJson) as typeof manifest;
  } catch {
    return null;
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    manifest.version !== 1 ||
    typeof manifest.id !== "string" ||
    !/^[\w-]{1,64}$/.test(manifest.id) ||
    !Array.isArray(manifest.items)
  ) {
    return null;
  }
  const base = directoryUri.replace(/\/+$/, "");
  const payloads: SharePayload[] = [];
  const leftOut: LeftOutShareItem[] = [];
  const expectedBytes: Record<string, number> = {};
  for (const entry of manifest.items as ReadonlyArray<unknown>) {
    if (entry === null || typeof entry !== "object") continue;
    const item = entry as ManifestItem;
    if (item.kind === "text" && typeof item.text === "string" && item.text !== "") {
      payloads.push({ shareType: "text", value: item.text, mimeType: "text/plain" });
    } else if (item.kind === "url" && typeof item.url === "string" && item.url !== "") {
      payloads.push({ shareType: "url", value: item.url, mimeType: "text/plain" });
    } else if (
      item.kind === "file" &&
      typeof item.file === "string" &&
      isPlainFileName(item.file)
    ) {
      const mimeType = typeof item.mimeType === "string" ? item.mimeType : undefined;
      const value = `${base}/${encodeURIComponent(item.file)}`;
      if (typeof item.bytes === "number" && item.bytes > 0) expectedBytes[value] = item.bytes;
      payloads.push({
        shareType: fileShareType(mimeType),
        value,
        ...(mimeType ? { mimeType } : {}),
        // The name the sending app gave it; the share model names the attachment by it.
        ...(typeof item.name === "string" ? { originalName: item.name } : {}),
      } as SharePayload);
    } else if (item.kind === "unreadable") {
      leftOut.push({
        name: typeof item.name === "string" && item.name !== "" ? item.name : "Shared item",
        reason: typeof item.reason === "string" ? item.reason : "unreadable",
      });
    }
  }
  return {
    id: manifest.id,
    createdMs: typeof manifest.createdMs === "number" ? manifest.createdMs : 0,
    payloads,
    leftOut,
    expectedBytes,
  };
}

/** A folder in the queue, as the app finds it. */
export interface QueueFolder {
  readonly name: string;
  readonly modifiedMs: number;
  /** The manifest's text; null when there is none yet. */
  readonly manifest: string | null;
  /** Failed to import too often to be tried on its own: only a launch or the user's Retry tries it. */
  readonly parked: boolean;
  /** Failed a moment ago: no automatic read takes it (the same return to Noli), only Retry. */
  readonly settling?: boolean;
  /**
   * Its last import was taken and never finished: the app ended during it, perhaps because of it.
   * No automatic read takes it again; a launch reports it, for the user to retry or discard.
   */
  readonly interrupted?: boolean;
}

/** A share the extension is still writing never takes this long; one left longer was killed. */
export const ABANDONED_PARTIAL_MS = 60 * 60 * 1000;
/** A share whose manifest this version cannot read is kept this long, for an update that can. */
export const UNREADABLE_SHARE_MS = 7 * 24 * 60 * 60 * 1000;

/** Which shares a read of the queue may import. */
export interface QueueRead {
  /** A parked share too, when no other share waits (at launch). */
  readonly includeParked: boolean;
  /** Only this folder's share, parked or not (the user's Retry of a share that failed). */
  readonly only?: string;
}

export interface QueuePlan {
  /** The oldest share to import now, with its folder's name, and whether it is parked. */
  readonly next: {
    readonly folder: string;
    readonly share: QueuedShare;
    readonly parked: boolean;
  } | null;
  /** Folders to delete: abandoned partial writes, and unreadable shares past their keep. */
  readonly remove: ReadonlyArray<string>;
  /** Shares waiting to be imported on their own: readable, not parked and not settling. */
  readonly waiting: number;
  /** Parked and interrupted shares (readable, not settling): what only a launch or Retry takes. */
  readonly parked: number;
  /** The oldest share whose last import was interrupted. */
  readonly interrupted: { readonly folder: string; readonly share: QueuedShare } | null;
}

/**
 * What the app does with the queue's folders: import the oldest readable share; delete a `.partial-`
 * write left past `ABANDONED_PARTIAL_MS` (a killed extension) and a share it cannot read left past
 * `UNREADABLE_SHARE_MS`; leave everything else (a write in progress, an unreadable share kept for a
 * later version) alone and out of the count of shares to import.
 */
export function planShareQueue(
  folders: ReadonlyArray<QueueFolder>,
  nowMs: number,
  directoryUri: (folder: string) => string,
  read: QueueRead = { includeParked: false },
): QueuePlan {
  let next: QueuePlan["next"] = null;
  // The oldest parked share, taken only when no other share waits: a share just sent comes first.
  let nextParked: QueuePlan["next"] = null;
  let interrupted: QueuePlan["interrupted"] = null;
  const remove: string[] = [];
  let waiting = 0;
  let parked = 0;
  for (const folder of folders) {
    const age = nowMs - folder.modifiedMs;
    if (folder.name.startsWith(".")) {
      if (folder.name.startsWith(".partial-") && age > ABANDONED_PARTIAL_MS)
        remove.push(folder.name);
      continue;
    }
    const share =
      folder.manifest === null ? null : readQueuedShare(folder.manifest, directoryUri(folder.name));
    if (share === null) {
      // No manifest: a folder the extension never finished naming cannot occur, so it is debris.
      if (age > (folder.manifest === null ? ABANDONED_PARTIAL_MS : UNREADABLE_SHARE_MS)) {
        remove.push(folder.name);
      }
      continue;
    }
    if (folder.settling !== true) {
      if (folder.parked || folder.interrupted === true) parked += 1;
      else waiting += 1;
    }
    const candidate = { folder: folder.name, share, parked: folder.parked };
    if (read.only !== undefined) {
      if (folder.name === read.only) next = candidate;
      continue;
    }
    if (folder.interrupted === true) {
      if (interrupted === null || share.createdMs < interrupted.share.createdMs) {
        interrupted = { folder: folder.name, share };
      }
      continue;
    }
    if (folder.settling === true) continue;
    if (folder.parked) {
      if (
        read.includeParked &&
        (nextParked === null || share.createdMs < nextParked.share.createdMs)
      ) {
        nextParked = candidate;
      }
      continue;
    }
    if (next === null || share.createdMs < next.share.createdMs) next = candidate;
  }
  return { next: next ?? nextParked, remove, waiting, parked, interrupted };
}

/** What a read of the queue found: its next share (if any) and the counts. */
export type QueueCounts = Pick<QueuePlan, "waiting" | "parked"> & {
  readonly next: { readonly parked: boolean } | null;
};

/**
 * The read after one that planned `plan`: a launch may try a parked share once nothing else waits,
 * and keeps that until a read takes a parked share or none is left, so shares sent with the launch
 * do not use it up. Every other read is followed by an automatic one.
 */
export function nextQueueReadAfter(read: QueueRead, plan: QueueCounts): QueueRead {
  // A Retry's read is followed by the read that was due: a launch's allowance stays, unless the
  // Retry took the parked share itself.
  if (read.only !== undefined) {
    return { includeParked: read.includeParked && plan.next?.parked !== true };
  }
  const keeps = read.includeParked && plan.next !== null && !plan.next.parked && plan.parked > 0;
  return keeps ? read : { includeParked: false };
}

/** Shares a read can take: those waiting, and parked ones when it may take them. */
export function queuedShareCountFor(read: QueueRead, plan: QueueCounts): number {
  return plan.waiting + (read.includeParked ? plan.parked : 0);
}

/**
 * The interrupted share a read reports instead of trying it again (an import that ends the app
 * would do so at every launch): at launch, once no other share waits.
 */
export function interruptedShareToReport<Interrupted>(
  read: QueueRead,
  plan: {
    readonly next: { readonly parked: boolean } | null;
    readonly interrupted: Interrupted | null;
  },
): Interrupted | null {
  const report =
    read.includeParked && read.only === undefined && (plan.next === null || plan.next.parked);
  return report ? plan.interrupted : null;
}
