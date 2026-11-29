/** @jest-environment node */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ShareInbox, type IntentPayload, type ShareFiles, type ShareSources } from "./inbox";
import { MAX_SHARE_TEXT, parseManifest } from "./manifest";
import { nodeFiles } from "./testing/node-files";

let root: string;
let container: string;
let inboxDir: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "share-inbox-"));
  container = path.join(root, "group");
  inboxDir = path.join(root, "inbox");
  mkdirSync(path.join(container, "Shares"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ID = "0f4e2c1a-9b8d-4e3f-a2b1-c0d9e8f7a6b5";
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

/** A share as the iOS extension writes it: `Shares/<id>/manifest.json` and its copies. */
function extensionShare(id = ID, directory = id) {
  const dir = path.join(container, "Shares", directory);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "0.png"), "png bytes");
  writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      version: 1,
      id,
      createdMs: 1,
      items: [
        { kind: "text", text: "Look at this" },
        { kind: "file", file: "0.png", name: "Screenshot.png", mimeType: "image/png", bytes: 9 },
      ],
    }),
  );
  return dir;
}

function iosInbox(now = () => 1_000) {
  const sources: ShareSources = { container, intent: null, sha256, now };
  return new ShareInbox(inboxDir, nodeFiles(), sources);
}

describe("iOS: from the App Group container", () => {
  it("moves a complete share into the inbox and deletes the container copy", async () => {
    const source = extensionShare();
    const inbox = iosInbox();
    await inbox.collect();
    expect(existsSync(source)).toBe(false);
    const shares = inbox.list();
    expect(shares.map((share) => share.manifest.id)).toEqual([ID]);
    expect(shares[0]!.manifest.items[0]).toEqual({ kind: "text", text: "Look at this" });
    expect(existsSync(path.join(inboxDir, ID, "0.png"))).toBe(true);
  });

  it("killed after copying but before deleting: collected once, never twice", async () => {
    extensionShare();
    // The earlier run renamed its copy into place, then the process died.
    await iosInbox().collect();
    extensionShare();
    const inbox = iosInbox();
    await inbox.collect();
    expect(inbox.list()).toHaveLength(1);
    expect(readdirSync(path.join(container, "Shares"))).toEqual([]);
  });

  it("killed while copying: the half copy is dropped and the share copied again", async () => {
    extensionShare();
    const half = path.join(inboxDir, `.partial-${ID}`);
    mkdirSync(half, { recursive: true });
    writeFileSync(path.join(half, "0.png"), "trunc");
    const inbox = iosInbox();
    await inbox.collect();
    expect(existsSync(half)).toBe(false);
    expect(inbox.list().map((share) => share.manifest.id)).toEqual([ID]);
  });

  it("leaves a share the extension is still writing, and drops one abandoned for a day", async () => {
    const writing = path.join(container, "Shares", ".partial-abc");
    mkdirSync(writing);
    let now = 1_000;
    const inbox = iosInbox(() => now);
    await inbox.collect();
    expect(existsSync(writing)).toBe(true);
    expect(inbox.list()).toEqual([]);
    now += 25 * 60 * 60 * 1000;
    await inbox.collect();
    expect(existsSync(writing)).toBe(false);
  });

  it("collects a share the extension finished but was killed before renaming", async () => {
    const partial = extensionShare(ID, `.partial-${ID}`);
    const inbox = iosInbox();
    await inbox.collect();
    expect(existsSync(partial)).toBe(false);
    expect(inbox.list().map((share) => share.manifest.id)).toEqual([ID]);
    expect(existsSync(path.join(inboxDir, ID, "0.png"))).toBe(true);
  });

  it("drops an unfinished extension share after a day even when a manifest is there", async () => {
    // A manifest for another id: not this partial's, so never collected.
    const stray = extensionShare("0f4e2c1a-0000-0000-0000-000000000000", `.partial-${ID}`);
    let now = 1_000;
    const inbox = iosInbox(() => now);
    await inbox.collect();
    expect(existsSync(stray)).toBe(true);
    now += 25 * 60 * 60 * 1000;
    await inbox.collect();
    expect(existsSync(stray)).toBe(false);
    expect(inbox.list()).toEqual([]);
  });

  it("discards a share whose manifest isn't one Noli writes", async () => {
    const bad = extensionShare("not-the-dir-name", ID);
    await iosInbox().collect();
    expect(existsSync(bad)).toBe(false);
    expect(iosInbox().list()).toEqual([]);
    const forged = path.join(container, "Shares", "f00d");
    mkdirSync(forged);
    writeFileSync(
      path.join(forged, "manifest.json"),
      JSON.stringify({
        version: 1,
        id: "f00d",
        createdMs: 1,
        items: [{ kind: "file", file: "../../noli-storage/noli-cache.db", name: "x" }],
      }),
    );
    await iosInbox().collect();
    expect(iosInbox().list()).toEqual([]);
  });
});

describe("parseManifest", () => {
  it("refuses path tricks, unknown kinds, duplicates and empty shares", () => {
    const base = { version: 1, id: "abc", createdMs: 1 };
    const of = (items: unknown[]) => parseManifest(JSON.stringify({ ...base, items }));
    expect(of([{ kind: "text", text: "hi" }])).not.toBeNull();
    expect(of([])).toBeNull();
    expect(of([{ kind: "file", file: "../x", name: "x" }])).toBeNull();
    expect(of([{ kind: "file", file: "0/a", name: "x" }])).toBeNull();
    expect(of([{ kind: "send", text: "hi" }])).toBeNull();
    expect(
      of([
        { kind: "file", file: "0.png", name: "a" },
        { kind: "file", file: "0.png", name: "b" },
      ]),
    ).toBeNull();
    expect(parseManifest(JSON.stringify({ ...base, id: "../evil", items: [] }))).toBeNull();
  });

  it("lists over-long text as left out instead of dropping the whole share", () => {
    const manifest = parseManifest(
      JSON.stringify({
        version: 1,
        id: "abc",
        createdMs: 1,
        items: [
          { kind: "text", text: "x".repeat(MAX_SHARE_TEXT + 1) },
          { kind: "url", url: "https://example.com" },
        ],
      }),
    );
    expect(manifest?.items).toEqual([
      { kind: "unreadable", name: "Shared text", reason: "too_long" },
      { kind: "url", url: "https://example.com" },
    ]);
    expect(parseManifest("{")).toBeNull();
  });
});

describe("Android: from the share intent", () => {
  function androidInbox(
    payloads: () => readonly IntentPayload[],
    clear: () => void,
    unreadable: ReadonlySet<string> = new Set(),
  ) {
    return new ShareInbox(inboxDir, nodeFiles(unreadable), {
      container: null,
      intent: { payloads, clear },
      sha256,
      now: () => 5_000,
    });
  }

  function sources() {
    const photo = path.join(root, "provider", "photo.jpg");
    const notes = path.join(root, "provider", "notes.txt");
    mkdirSync(path.dirname(photo), { recursive: true });
    writeFileSync(photo, "jpeg");
    writeFileSync(notes, "hello");
    const payloads: IntentPayload[] = [
      { value: "https://example.com/a", shareType: "url", mimeType: "text/plain" },
      { value: photo, shareType: "image", mimeType: "image/jpeg" },
      // A .txt shared as text/plain through EXTRA_STREAM, as expo-sharing's
      // parser reports it with patches/expo-sharing@58.0.21.patch.
      { value: notes, shareType: "file", mimeType: "text/plain" },
    ];
    return { photo, notes, payloads };
  }

  it("names a file by the provider's display name, which content URIs don't carry", async () => {
    const { notes } = sources();
    const inbox = androidInbox(
      () => [
        {
          value: notes,
          shareType: "file",
          mimeType: "text/plain",
          originalName: "Meeting notes.txt",
        },
      ],
      jest.fn(),
    );
    await inbox.collect();
    expect(inbox.list()[0]!.manifest.items).toEqual([
      { kind: "file", file: "0.txt", name: "Meeting notes.txt", mimeType: "text/plain", bytes: 5 },
    ]);
  });

  it("journals, copies and clears the intent; a redelivered intent is the same share", async () => {
    const { payloads } = sources();
    let pending: readonly IntentPayload[] = payloads;
    const clear = jest.fn(() => {
      pending = [];
    });
    const inbox = androidInbox(() => pending, clear);
    await inbox.collect();
    expect(clear).toHaveBeenCalledTimes(1);
    const [share] = inbox.list();
    expect(share!.manifest.items).toEqual([
      { kind: "url", url: "https://example.com/a" },
      { kind: "file", file: "1.jpg", name: "photo.jpg", mimeType: "image/jpeg", bytes: 4 },
      { kind: "file", file: "2.txt", name: "notes.txt", mimeType: "text/plain", bytes: 5 },
    ]);
    // Reopened from Recents after the process died: Android hands the same intent again.
    pending = payloads;
    await inbox.collect();
    expect(inbox.list()).toHaveLength(1);
  });

  it("killed while copying: resumes from the journal; a source it may no longer read is listed", async () => {
    const { photo, payloads } = sources();
    let pending: readonly IntentPayload[] = payloads;
    // First run: journaled, then the process died before copying finished.
    const dying = androidInbox(
      () => pending,
      () => {
        pending = [];
        throw new Error("killed");
      },
    );
    await expect(dying.collect()).rejects.toThrow("killed");
    expect(readdirSync(inboxDir).some((name) => name.startsWith(".partial-"))).toBe(true);
    // Next launch: no intent any more, and the provider's grant is gone for the photo.
    const inbox = androidInbox(() => [], jest.fn(), new Set([photo]));
    await inbox.collect();
    const [share] = inbox.list();
    expect(share!.manifest.items.map((item) => item.kind)).toEqual(["url", "unreadable", "file"]);
    expect(share!.manifest.items[1]).toEqual({
      kind: "unreadable",
      name: "photo.jpg",
      reason: "gone",
    });
    expect(readdirSync(inboxDir).some((name) => name.startsWith(".partial-"))).toBe(false);
  });

  it("lists a file over 32 MiB instead of copying it", async () => {
    const big = path.join(root, "big.bin");
    writeFileSync(big, Buffer.alloc(32 * 1024 * 1024 + 1));
    const inbox = androidInbox(() => [{ value: big, shareType: "file" }], jest.fn());
    await inbox.collect();
    expect(inbox.list()[0]!.manifest.items).toEqual([
      { kind: "unreadable", name: "big.bin", reason: "too_large" },
    ]);
  });

  it("never asks a provider for a size, which can read the whole stream", async () => {
    const big = path.join(root, "unsized.bin");
    writeFileSync(big, Buffer.alloc(32 * 1024 * 1024 + 1));
    // Expo's content-URI length() without OpenableColumns.SIZE reads to the
    // end in 8 KiB steps: model that, and count what it would pull.
    let readForSize = 0;
    const files = nodeFiles();
    const readWhole = jest.spyOn(files, "readBytes");
    const expoLike = {
      ...files,
      size: (source: string) => {
        readForSize += readFileSync(source).byteLength;
        return readForSize;
      },
    } as ShareFiles;
    const inbox = new ShareInbox(inboxDir, expoLike, {
      container: null,
      intent: { payloads: () => [{ value: big, shareType: "file" }], clear: jest.fn() },
      sha256,
      now: () => 5_000,
    });
    await inbox.collect();
    expect(inbox.list()[0]!.manifest.items).toEqual([
      { kind: "unreadable", name: "unsized.bin", reason: "too_large" },
    ]);
    // Bounded by the copy alone: nothing read the stream whole, and no partial copy is left.
    expect(readForSize).toBe(0);
    expect(readWhole).not.toHaveBeenCalled();
    expect(readdirSync(path.join(inboxDir, inbox.list()[0]!.manifest.id))).toEqual([
      "manifest.json",
    ]);
  });

  it("keeps the journal until the share's rename commits", async () => {
    const { payloads } = sources();
    const files = nodeFiles();
    let killAtRename = true;
    const dying: ShareFiles = {
      ...files,
      move: (from, to) => {
        if (killAtRename && path.basename(from).startsWith(".partial-")) {
          killAtRename = false;
          throw new Error("killed");
        }
        files.move(from, to);
      },
    };
    let pending: readonly IntentPayload[] = payloads;
    const clear = () => {
      pending = [];
    };
    const inbox = new ShareInbox(inboxDir, dying, {
      container: null,
      intent: { payloads: () => pending, clear },
      sha256,
      now: () => 5_000,
    });
    await expect(inbox.collect()).rejects.toThrow("killed");
    // Next launch: the intent is gone; the journal still names the share.
    await inbox.collect();
    const [share] = inbox.list();
    expect(share!.manifest.items.map((item) => item.kind)).toEqual(["url", "file", "file"]);
    expect(readdirSync(share!.directory)).not.toContain("journal.json");
  });

  it("lists over-long shared text as left out", async () => {
    const inbox = androidInbox(
      () => [{ value: "y".repeat(MAX_SHARE_TEXT + 1), shareType: "text" }],
      jest.fn(),
    );
    await inbox.collect();
    expect(inbox.list()[0]!.manifest.items).toEqual([
      { kind: "unreadable", name: "Shared text", reason: "too_long" },
    ]);
  });
});
