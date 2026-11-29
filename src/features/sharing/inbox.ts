import {
  MANIFEST,
  MAX_SHARE_TEXT,
  parseManifest,
  SHARE_ID,
  type ShareEntry,
  type ShareManifest,
} from "./manifest";

/*
 * The share inbox: app-private, excluded from backup, where
 * a share waits until the user picks its machine and thread. Collecting
 * moves shares in from where the OS handed them over:
 *
 * - iOS: the extension's App Group container (`Shares/<id>/`). Each share is
 *   copied to `.partial-<id>`, renamed to `<id>`, and only then deleted from
 *   the container, so a process killed at any step finds the share in one
 *   place or both, never neither; and the id names it in both, so it is
 *   never collected twice.
 * - Android: the SEND/SEND_MULTIPLE intent. Its payload is journaled before
 *   any file is copied; a process killed while copying resumes from the
 *   journal (a source the OS no longer lets Noli read is listed as rejected).
 *   The id is a digest of the payload, so an intent redelivered after the
 *   process died (reopened from Recents) is recognised.
 *
 * Nothing in here touches the network or a mesh node.
 */

/** Files by URI; the native implementation is expo-file-system (native-inbox.ts). */
export interface ShareFiles {
  /** Names directly under `directory`; empty when it doesn't exist. */
  list(directory: string): string[];
  exists(path: string): boolean;
  readText(path: string): string;
  writeText(path: string, text: string): void;
  readBytes(path: string): Promise<Uint8Array>;
  /**
   * Copies `from` to `to` as one sequential stream and stops as soon as more
   * than `maxBytes` have been read: the size copied, or `null` (and no `to`)
   * when over. The source is never asked for its size: a provider may report
   * none or a wrong one, and asking can itself read the whole stream (Expo's
   * content-URI length falls back to reading to the end).
   */
  copyBounded(from: string, to: string, maxBytes: number): Promise<number | null>;
  makeDirectory(path: string): void;
  /** Copies a whole directory. */
  copyDirectory(from: string, to: string): void;
  /** Renames within one volume. */
  move(from: string, to: string): void;
  /** Deletes a file or a whole directory; nothing when it's absent. */
  remove(path: string): void;
}

/** What Android's share intent carried (expo-sharing's raw `SharePayload`). */
export interface IntentPayload {
  readonly value: string;
  readonly shareType: "text" | "url" | "audio" | "image" | "video" | "file";
  readonly mimeType?: string;
  /** The provider's display name (patches/expo-sharing@58.0.21.patch). */
  readonly originalName?: string | null;
}

export interface ShareSources {
  /** The App Group container directory (iOS), or `null`. */
  readonly container: string | null;
  /** Android: the pending intent's payload, and how to drop it once journaled. */
  readonly intent: {
    readonly payloads: () => readonly IntentPayload[];
    readonly clear: () => void;
  } | null;
  readonly sha256: (text: string) => Promise<string>;
  readonly now: () => number;
}

/** A share in the inbox, ready to be prepared. */
export interface InboxShare {
  readonly manifest: ShareManifest;
  /** Its directory: `<directory>/<file>` is a copied file. */
  readonly directory: string;
}

/** Files larger than this are listed as not copied (the Swift extension uses the same bound). */
export const MAX_SHARE_FILE_BYTES = 32 * 1024 * 1024;
const PARTIAL = ".partial-";
const JOURNAL = "journal.json";
/** An extension killed mid-write leaves `.partial-*` in the container; gone after a day. */
const STALE_PARTIAL_MS = 24 * 60 * 60 * 1000;

export const join = (directory: string, name: string) => `${directory.replace(/\/+$/, "")}/${name}`;

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "application/pdf": "pdf",
};

/** The last path segment of a content URI, decoded, as the file's display name. */
function intentName(uri: string, index: number): string {
  const segment = uri.split(/[?#]/)[0]!.split("/").filter(Boolean).at(-1) ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep the raw segment.
  }
  const name = decoded.split(/[/:]/).at(-1)?.trim() ?? "";
  return name && name.length <= 255 ? name : `Shared file ${index + 1}`;
}

export class ShareInbox {
  constructor(
    private readonly directory: string,
    private readonly files: ShareFiles,
    private readonly sources: ShareSources,
  ) {}

  /** Moves new shares into the inbox and finishes any a killed process left half done. */
  async collect(): Promise<void> {
    this.files.makeDirectory(this.directory);
    for (const name of this.files.list(this.directory)) {
      if (!name.startsWith(PARTIAL)) continue;
      const partial = join(this.directory, name);
      // Android: resume from the journal. iOS: start over from the container.
      // A share killed after its rename keeps the journal; the rename committed it.
      if (this.files.exists(join(partial, JOURNAL))) await this.copyIntent(partial);
      else this.files.remove(partial);
    }
    if (this.sources.container) this.collectContainer(this.sources.container);
    if (this.sources.intent) await this.collectIntent(this.sources.intent);
  }

  /** Complete shares in the inbox, oldest first. Malformed ones are deleted. */
  list(): InboxShare[] {
    const shares: InboxShare[] = [];
    for (const name of this.files.list(this.directory)) {
      if (name.startsWith(".") || !SHARE_ID.test(name)) continue;
      const directory = join(this.directory, name);
      // The journal of an Android share renamed into place just before a kill.
      this.files.remove(join(directory, JOURNAL));
      const manifest = this.read(directory);
      if (!manifest || manifest.id !== name) {
        this.files.remove(directory);
        continue;
      }
      shares.push({ manifest, directory });
    }
    return shares.sort((a, b) => a.manifest.createdMs - b.manifest.createdMs);
  }

  /** Deletes a share (applied to a draft, or discarded). */
  remove(id: string): void {
    if (SHARE_ID.test(id)) this.files.remove(join(this.directory, id));
  }

  private read(directory: string): ShareManifest | null {
    const path = join(directory, MANIFEST);
    if (!this.files.exists(path)) return null;
    try {
      return parseManifest(this.files.readText(path));
    } catch {
      return null;
    }
  }

  private collectContainer(container: string): void {
    const shares = join(container, "Shares");
    for (const name of this.files.list(shares)) {
      const source = join(shares, name);
      const partial = name.startsWith(PARTIAL);
      const id = partial ? name.slice(PARTIAL.length) : name;
      const manifest = SHARE_ID.test(id) ? this.read(source) : null;
      if (partial && (!manifest || manifest.id !== id)) {
        // The extension is still writing it, or was killed while it did:
        // dropped once it has stayed incomplete for a day.
        if (this.isStale(source)) this.files.remove(source);
        continue;
      }
      // A partial with its whole manifest was killed between writing it and
      // the rename: the share is complete, so it is collected like any other.
      if (!manifest || manifest.id !== id) {
        this.files.remove(source);
        continue;
      }
      const target = join(this.directory, id);
      if (!this.files.exists(target)) {
        const copy = join(this.directory, `${PARTIAL}${id}`);
        this.files.remove(copy);
        this.files.copyDirectory(source, copy);
        this.files.move(copy, target);
      }
      this.files.remove(source);
    }
  }

  /** Whether the extension's `.partial-<uuid>` at `path` was first seen over a day ago. */
  private isStale(path: string): boolean {
    const journal = join(path, ".created");
    if (!this.files.exists(journal)) {
      this.files.writeText(journal, String(this.sources.now()));
      return false;
    }
    const created = Number(this.files.readText(journal));
    return !Number.isFinite(created) || this.sources.now() - created > STALE_PARTIAL_MS;
  }

  private async collectIntent(intent: NonNullable<ShareSources["intent"]>): Promise<void> {
    const payloads = intent.payloads().filter((payload) => payload.value !== "");
    if (payloads.length === 0) return;
    const digest = await this.sources.sha256(JSON.stringify(payloads));
    const id = `a-${digest.slice(0, 40).toLowerCase()}`;
    if (!SHARE_ID.test(id)) throw new Error("The share digest is not hexadecimal.");
    const target = join(this.directory, id);
    const partial = join(this.directory, `${PARTIAL}${id}`);
    if (!this.files.exists(target) && !this.files.exists(partial)) {
      this.files.makeDirectory(partial);
      // The journal goes first: from here a killed process loses nothing it could still read.
      this.files.writeText(
        join(partial, JOURNAL),
        JSON.stringify({ id, createdMs: this.sources.now(), payloads }),
      );
    }
    intent.clear();
    if (this.files.exists(partial)) await this.copyIntent(partial);
  }

  /** Copies a journaled intent's files and renames the share into place. */
  private async copyIntent(partial: string): Promise<void> {
    let journal: { id: string; createdMs: number; payloads: IntentPayload[] };
    try {
      journal = JSON.parse(this.files.readText(join(partial, JOURNAL))) as typeof journal;
    } catch {
      this.files.remove(partial);
      return;
    }
    if (!SHARE_ID.test(journal.id) || !Array.isArray(journal.payloads)) {
      this.files.remove(partial);
      return;
    }
    const items: ShareEntry[] = [];
    for (const [index, payload] of journal.payloads.slice(0, 16).entries()) {
      if (payload.shareType === "text") {
        items.push(
          payload.value.length > MAX_SHARE_TEXT
            ? { kind: "unreadable", name: "Shared text", reason: "too_long" }
            : { kind: "text", text: payload.value },
        );
        continue;
      }
      if (payload.shareType === "url" && !payload.value.startsWith("content:")) {
        items.push({ kind: "url", url: payload.value });
        continue;
      }
      const name = payload.originalName?.trim()
        ? payload.originalName.trim().slice(0, 255)
        : intentName(payload.value, index);
      const mimeType = payload.mimeType ?? null;
      const extension = EXTENSIONS[mimeType ?? ""] ?? name.split(".").at(-1)?.toLowerCase() ?? "";
      const file = /^[a-z0-9]{1,10}$/.test(extension) ? `${index}.${extension}` : String(index);
      try {
        const copied = await this.files.copyBounded(
          payload.value,
          join(partial, file),
          MAX_SHARE_FILE_BYTES,
        );
        if (copied === null) {
          items.push({ kind: "unreadable", name, reason: "too_large" });
          continue;
        }
        items.push({ kind: "file", file, name, mimeType, bytes: copied });
      } catch {
        // The OS no longer grants access (the process died since the share).
        items.push({ kind: "unreadable", name, reason: "gone" });
      }
    }
    const manifest: ShareManifest = {
      version: 1,
      id: journal.id,
      createdMs: journal.createdMs,
      items,
    };
    this.files.writeText(join(partial, MANIFEST), JSON.stringify(manifest));
    // Rename first: until it commits, the journal is what a restart resumes from.
    const target = join(this.directory, journal.id);
    this.files.move(partial, target);
    this.files.remove(join(target, JOURNAL));
  }
}
