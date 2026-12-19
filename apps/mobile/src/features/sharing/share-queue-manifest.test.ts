import { describe, expect, it } from "vite-plus/test";

import {
  ABANDONED_PARTIAL_MS,
  interruptedShareToReport,
  UNREADABLE_SHARE_MS,
  nextQueueReadAfter,
  planShareQueue,
  queuedShareCountFor,
  readQueuedShare,
  type QueueFolder,
  type QueueRead,
} from "./share-queue-manifest";

const DIRECTORY = "file:///group/Shares-v2/1b2c/";
const ID = "3f2a9c1e-0000-4000-8000-000000000001";

describe("the share extension's queue", () => {
  it("turns a manifest into the payloads expo-sharing would give, and lists what was left out", () => {
    const manifest = JSON.stringify({
      version: 1,
      id: ID,
      createdMs: 1_700_000_000_000,
      items: [
        { kind: "text", text: "Look at this" },
        { kind: "url", url: "https://example.com/page" },
        { kind: "file", file: "0.heic", name: "IMG_0001.HEIC", bytes: 10, mimeType: "image/heic" },
        {
          kind: "file",
          file: "1.pdf",
          name: "Report Q3.pdf",
          bytes: 20,
          mimeType: "application/pdf",
        },
        { kind: "file", file: "2.bin", name: "data", bytes: 3 },
        { kind: "unreadable", name: "Huge.mov", reason: "too_large" },
        null,
        "stray",
      ],
    });
    expect(readQueuedShare(manifest, DIRECTORY)).toEqual({
      id: ID,
      createdMs: 1_700_000_000_000,
      payloads: [
        { shareType: "text", value: "Look at this", mimeType: "text/plain" },
        { shareType: "url", value: "https://example.com/page", mimeType: "text/plain" },
        {
          shareType: "image",
          value: "file:///group/Shares-v2/1b2c/0.heic",
          mimeType: "image/heic",
          originalName: "IMG_0001.HEIC",
        },
        {
          shareType: "file",
          value: "file:///group/Shares-v2/1b2c/1.pdf",
          mimeType: "application/pdf",
          originalName: "Report Q3.pdf",
        },
        { shareType: "file", value: "file:///group/Shares-v2/1b2c/2.bin", originalName: "data" },
      ],
      leftOut: [{ name: "Huge.mov", reason: "too_large" }],
      expectedBytes: {
        "file:///group/Shares-v2/1b2c/0.heic": 10,
        "file:///group/Shares-v2/1b2c/1.pdf": 20,
        "file:///group/Shares-v2/1b2c/2.bin": 3,
      },
    });
  });

  it("never names a file outside its share's folder", () => {
    const manifest = JSON.stringify({
      version: 1,
      id: ID,
      items: [
        { kind: "file", file: "../../Library/secret", name: "x" },
        { kind: "file", file: "a/b", name: "y" },
      ],
    });
    expect(readQueuedShare(manifest, DIRECTORY)?.payloads).toEqual([]);
  });

  it("refuses a manifest it cannot read", () => {
    expect(readQueuedShare("{", DIRECTORY)).toBeNull();
    expect(readQueuedShare("null", DIRECTORY)).toBeNull();
    expect(
      readQueuedShare(JSON.stringify({ version: 2, id: ID, items: [] }), DIRECTORY),
    ).toBeNull();
    expect(readQueuedShare(JSON.stringify({ version: 1, items: [] }), DIRECTORY)).toBeNull();
    expect(
      readQueuedShare(JSON.stringify({ version: 1, id: "../x", items: [] }), DIRECTORY),
    ).toBeNull();
  });
});

describe("planning the queue", () => {
  const NOW = 1_800_000_000_000;
  const manifest = (id: string, createdMs: number) =>
    JSON.stringify({ version: 1, id, createdMs, items: [{ kind: "text", text: id }] });
  const plan = (folders: ReadonlyArray<QueueFolder>) =>
    planShareQueue(folders, NOW, (folder) => `file:///group/Shares-v2/${folder}`);

  it("imports the oldest share and leaves a write in progress alone", () => {
    const result = plan([
      { name: "b", modifiedMs: NOW, manifest: manifest("b", 2), parked: false },
      { name: "a", modifiedMs: NOW, manifest: manifest("a", 1), parked: false },
      { name: ".partial-c", modifiedMs: NOW - 1000, manifest: null, parked: false },
    ]);
    expect(result.next?.folder).toBe("a");
    expect(result.next?.share.id).toBe("a");
    expect(result.remove).toEqual([]);
  });

  it("deletes what a killed extension left, and keeps an unreadable share for a while", () => {
    const result = plan([
      {
        name: ".partial-old",
        modifiedMs: NOW - ABANDONED_PARTIAL_MS - 1,
        manifest: null,
        parked: false,
      },
      {
        name: "no-manifest",
        modifiedMs: NOW - ABANDONED_PARTIAL_MS - 1,
        manifest: null,
        parked: false,
      },
      {
        name: "newer",
        modifiedMs: NOW - 1000,
        manifest: JSON.stringify({ version: 2 }),
        parked: false,
      },
      { name: "stale", modifiedMs: NOW - UNREADABLE_SHARE_MS - 1, manifest: "{", parked: false },
    ]);
    expect(result.next).toBeNull();
    expect(result.remove).toEqual([".partial-old", "no-manifest", "stale"]);
  });

  it("skips a parked share unless asked, so the shares after it still import", () => {
    const folders = [
      { name: "stuck", modifiedMs: NOW, manifest: manifest("stuck", 1), parked: true },
      { name: "later", modifiedMs: NOW, manifest: manifest("later", 2), parked: false },
    ];
    const automatic = plan(folders);
    expect(automatic.next?.folder).toBe("later");
    expect(automatic.waiting).toBe(1);
    const launch = (shares: typeof folders) =>
      planShareQueue(shares, NOW, (folder) => folder, { includeParked: true });
    // At launch a share just sent comes first; the parked one is tried once nothing else waits.
    expect(launch(folders).next).toMatchObject({ folder: "later", parked: false });
    expect(launch(folders).parked).toBe(1);
    expect(launch(folders.slice(0, 1)).next).toMatchObject({ folder: "stuck", parked: true });
  });

  it("tries a parked share at launch after the shares sent with the launch", () => {
    let folders = [
      { name: "parked", modifiedMs: NOW, manifest: manifest("parked", 1), parked: true },
      { name: "sent", modifiedMs: NOW, manifest: manifest("sent", 2), parked: false },
    ];
    let read: QueueRead = { includeParked: true };
    const first = planShareQueue(folders, NOW, (folder) => folder, read);
    expect(first.next?.folder).toBe("sent");
    expect(queuedShareCountFor(read, first)).toBe(2);
    read = nextQueueReadAfter(read, first);
    folders = folders.filter((folder) => folder.name !== "sent"); // imported
    const second = planShareQueue(folders, NOW, (folder) => folder, read);
    // One fewer than before, so the refresh goes on to the parked share.
    expect(queuedShareCountFor(read, second)).toBe(1);
    expect(second.next?.folder).toBe("parked");
    read = nextQueueReadAfter(read, second);
    expect(read).toEqual({ includeParked: false });
  });

  it("keeps a launch's parked allowance across a Retry", () => {
    const folders = [
      {
        name: "failed",
        modifiedMs: NOW,
        manifest: manifest("failed", 1),
        parked: false,
        settling: true,
      },
      { name: "parked", modifiedMs: NOW, manifest: manifest("parked", 2), parked: true },
    ];
    const retry: QueueRead = { includeParked: true, only: "failed" };
    const plan = planShareQueue(folders, NOW, (folder) => folder, retry);
    expect(plan.next?.folder).toBe("failed");
    expect(interruptedShareToReport(retry, plan)).toBeNull();
    expect(nextQueueReadAfter(retry, plan)).toEqual({ includeParked: true });
    // A Retry that takes the parked share itself uses the allowance up.
    const parkedRetry: QueueRead = { includeParked: true, only: "parked" };
    const parkedPlan = planShareQueue(folders, NOW, (folder) => folder, parkedRetry);
    expect(parkedPlan.next?.folder).toBe("parked");
    expect(nextQueueReadAfter(parkedRetry, parkedPlan)).toEqual({ includeParked: false });
  });

  it("ends the launch's parked allowance when no parked share is left", () => {
    const folders = [
      { name: "sent", modifiedMs: NOW, manifest: manifest("sent", 1), parked: false },
    ];
    const launch = planShareQueue(folders, NOW, (folder) => folder, { includeParked: true });
    expect(nextQueueReadAfter({ includeParked: true }, launch)).toEqual({ includeParked: false });
  });

  it("never tries an interrupted import again on its own: a launch reports it", () => {
    let folders = [
      {
        name: "crashed",
        modifiedMs: NOW,
        manifest: manifest("crashed", 1),
        parked: false,
        interrupted: true,
      },
      { name: "parked", modifiedMs: NOW, manifest: manifest("parked", 2), parked: true },
      { name: "sent", modifiedMs: NOW, manifest: manifest("sent", 3), parked: false },
    ];
    const at = (read: QueueRead) => planShareQueue(folders, NOW, (folder) => folder, read);
    // A launch takes the share sent with it first, and keeps its allowance.
    let read: QueueRead = { includeParked: true };
    const first = at(read);
    expect(first.next?.folder).toBe("sent");
    expect(interruptedShareToReport(read, first)).toBeNull();
    read = nextQueueReadAfter(read, first);
    folders = folders.filter((folder) => folder.name !== "sent"); // imported
    // Then it reports the interrupted share rather than trying it or the parked one.
    const second = at(read);
    expect(queuedShareCountFor(read, second)).toBe(2);
    expect(interruptedShareToReport(read, second)?.folder).toBe("crashed");
    // Any number of launches: reported, never taken; automatic reads leave it alone.
    for (let launch = 0; launch < 5; launch += 1) {
      const plan = at({ includeParked: true });
      expect(plan.next?.folder).not.toBe("crashed");
      expect(interruptedShareToReport({ includeParked: true }, plan)?.folder).toBe("crashed");
    }
    const automatic = at({ includeParked: false });
    expect(automatic.next).toBeNull();
    expect(interruptedShareToReport({ includeParked: false }, automatic)).toBeNull();
    // Retry from the report takes it.
    expect(at({ includeParked: false, only: "crashed" }).next?.folder).toBe("crashed");
  });

  it("leaves a share that failed a moment ago to Retry", () => {
    const folders = [
      {
        name: "failed",
        modifiedMs: NOW,
        manifest: manifest("failed", 1),
        parked: false,
        settling: true,
      },
      { name: "later", modifiedMs: NOW, manifest: manifest("later", 2), parked: false },
    ];
    const automatic = plan(folders);
    expect(automatic.next?.folder).toBe("later");
    expect(automatic.waiting).toBe(1);
    expect(plan(folders.slice(0, 1)).next).toBeNull();
    const launch = planShareQueue(folders.slice(0, 1), NOW, (folder) => folder, {
      includeParked: true,
    });
    expect(launch.next).toBeNull();
    const retry = planShareQueue(folders, NOW, (folder) => folder, {
      includeParked: false,
      only: "failed",
    });
    expect(retry.next?.folder).toBe("failed");
  });

  it("retries only the share that failed", () => {
    const folders = [
      { name: "old-stuck", modifiedMs: NOW, manifest: manifest("old-stuck", 1), parked: true },
      { name: "failed", modifiedMs: NOW, manifest: manifest("failed", 2), parked: true },
      { name: "later", modifiedMs: NOW, manifest: manifest("later", 3), parked: false },
    ];
    const retry = (only: string) =>
      planShareQueue(folders, NOW, (folder) => folder, { includeParked: false, only });
    expect(retry("failed").next?.folder).toBe("failed");
    expect(retry("later").next?.folder).toBe("later");
    // Gone since (discarded, or imported by another read): nothing to retry.
    expect(retry("gone").next).toBeNull();
    expect(retry("gone").waiting).toBe(1);
  });
});
