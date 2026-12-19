import { describe, expect, it } from "vite-plus/test";

import { queuedShareCreatedMs, queuedSharePayloads } from "./share-queue-manifest";

const DIRECTORY = "file:///group/Shares-v2/1b2c/";

describe("the share extension's queue", () => {
  it("turns a manifest into the payloads expo-sharing would give", () => {
    const manifest = JSON.stringify({
      version: 1,
      id: "1b2c",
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
      ],
    });
    expect(queuedShareCreatedMs(manifest)).toBe(1_700_000_000_000);
    expect(queuedSharePayloads(manifest, DIRECTORY)).toEqual([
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
    ]);
  });

  it("never names a file outside its share's folder", () => {
    const manifest = JSON.stringify({
      version: 1,
      items: [
        { kind: "file", file: "../../Library/secret", name: "x" },
        { kind: "file", file: "a/b", name: "y" },
      ],
    });
    expect(queuedSharePayloads(manifest, DIRECTORY)).toEqual([]);
  });

  it("refuses a manifest it cannot read", () => {
    expect(queuedSharePayloads("{", DIRECTORY)).toBeNull();
    expect(queuedSharePayloads(JSON.stringify({ version: 2, items: [] }), DIRECTORY)).toBeNull();
    expect(queuedShareCreatedMs("{")).toBeNull();
  });
});
