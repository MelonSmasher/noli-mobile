import { describe, expect, it } from "vite-plus/test";

import { trackShareFileReads, type ShareFileReads } from "./queued-share-reads";

function reads(sizes: Record<string, number>, base64: Record<string, string> = {}): ShareFileReads {
  return {
    readBase64: async (uri) => base64[uri] ?? "",
    readSize: async (uri) => sizes[uri] ?? 0,
    persistFile: async (uri) => `${uri}.saved`,
    renderJpeg: async (uri) => ({ base64: "YWJj", uri: `${uri}.jpg` }),
  };
}

describe("watching a queued share's file reads", () => {
  it("counts a queued file that reads as empty as a failed read", async () => {
    const tracked = trackShareFileReads(reads({}), { "file:///q/0.pdf": 50 });
    await expect(tracked.reads.readSize("file:///q/0.pdf")).rejects.toThrow("read as empty");
    await expect(tracked.reads.readBase64("file:///q/0.pdf")).rejects.toThrow("read as empty");
    expect(tracked.failures).toHaveLength(2);
  });

  it("counts a saved copy of a file with bytes that reads as empty as a failed read", async () => {
    // A queued file, and a resized photo the extension never recorded.
    const tracked = trackShareFileReads(reads({ "file:///cache/render.jpg": 900 }), {
      "file:///q/0.pdf": 50,
    });
    const copy = await tracked.reads.persistFile("file:///q/0.pdf", "a.pdf");
    const render = await tracked.reads.persistFile("file:///cache/render.jpg", "b.jpg");
    await expect(tracked.reads.readSize(copy)).rejects.toThrow("read as empty");
    await expect(tracked.reads.readSize(render)).rejects.toThrow("read as empty");
    expect(tracked.failures).toHaveLength(2);
  });

  it("leaves a file that really is empty to the share model's warning", async () => {
    const tracked = trackShareFileReads(reads({}), {});
    await expect(tracked.reads.readSize("file:///q/empty.txt")).resolves.toBe(0);
    const copy = await tracked.reads.persistFile("file:///q/empty.txt", "empty.txt");
    await expect(tracked.reads.readSize(copy)).resolves.toBe(0);
    expect(tracked.failures).toHaveLength(0);
  });

  it("saves a file whose own size cannot be read, leaving it to the share model", async () => {
    const tracked = trackShareFileReads(
      {
        ...reads({}),
        readSize: async () => {
          throw new Error("unreadable");
        },
      },
      {},
    );
    await expect(tracked.reads.persistFile("file:///cache/a.jpg", "a.jpg")).resolves.toBe(
      "file:///cache/a.jpg.saved",
    );
    expect(tracked.failures).toHaveLength(0);
  });

  it("counts a JPEG render that fails after decoding, not one that cannot decode", async () => {
    const undecodable = trackShareFileReads({ ...reads({}), renderJpeg: async () => null }, {});
    await expect(
      undecodable.reads.renderJpeg("data:image/svg+xml;base64,AAAA"),
    ).resolves.toBeNull();
    expect(undecodable.failures).toHaveLength(0);
    const fullDisk = trackShareFileReads(
      {
        ...reads({}),
        renderJpeg: async () => {
          throw new Error("ENOSPC");
        },
      },
      {},
    );
    await expect(fullDisk.reads.renderJpeg("data:image/heic;base64,AAAA")).rejects.toThrow(
      "ENOSPC",
    );
    expect(fullDisk.failures).toHaveLength(1);
  });

  it("counts a saved copy of a rendered JPEG that reads as empty as a failed read", async () => {
    const tracked = trackShareFileReads(reads({}), {});
    const rendered = await tracked.reads.renderJpeg("data:image/heic;base64,AAAA");
    const copy = await tracked.reads.persistFile(rendered!.uri, "IMG_0001.jpg");
    await expect(tracked.reads.readSize(copy)).rejects.toThrow("read as empty");
  });

  it("counts a read or save that throws", async () => {
    const tracked = trackShareFileReads(
      {
        ...reads({}),
        persistFile: async () => {
          throw new Error("ERR_VAULT_LOCKED");
        },
      },
      {},
    );
    await expect(tracked.reads.persistFile("file:///q/a", "a")).rejects.toThrow("ERR_VAULT_LOCKED");
    expect(tracked.failures).toHaveLength(1);
  });
});
