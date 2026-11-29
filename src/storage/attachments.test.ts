import { AttachmentLimitError, fileName } from "./attachments";
import type { NamespaceHandle } from "./context";
import type { Storage } from "./storage";
import { server, TestStorage } from "./testing/harness";

const IMAGE = { name: "screen.png", mimeType: "image/png" };

function bytes(size: number, fill = 7): Uint8Array {
  return new Uint8Array(size).fill(fill);
}

describe("attachment store", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  const limits = { attachmentBytes: 100, attachmentTotalBytes: 250, attachmentFiles: 4 };
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits });
    ns = await storage.bindServer(server("mac-a", "server-1"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  async function download(remoteId: string, size: number) {
    const writer = await storage.attachments.beginDownload(ns, remoteId, size, IMAGE);
    for (let offset = 0; offset < size; offset += 32) {
      await writer.append(bytes(Math.min(32, size - offset), offset & 0xff));
    }
    return writer.commit();
  }

  it("caches downloads chunk by chunk and finds them again", async () => {
    const cached = await download("att-1", 90);
    expect(cached).toMatchObject({ state: "cached", bytes: 90, remoteId: "att-1" });
    expect(await storage.attachments.findDownload(ns, "att-1")).toMatchObject({ id: cached.id });
    expect((await storage.attachments.read(cached.id))?.byteLength).toBe(90);
    expect(await harness.files.list()).toEqual([fileName(cached.id)]);
  });

  it("refuses files over the per-file bound and chunks beyond the announced size", async () => {
    await expect(storage.attachments.addDraftFile(ns, bytes(101), IMAGE)).rejects.toBeInstanceOf(
      AttachmentLimitError,
    );
    const writer = await storage.attachments.beginDownload(ns, "att-2", 10, IMAGE);
    await expect(writer.append(bytes(11))).rejects.toBeInstanceOf(AttachmentLimitError);
    await writer.abort();
    expect(await storage.attachments.usage()).toEqual({ files: 0, bytes: 0 });
    expect(await harness.files.list()).toEqual([]);
  });

  it("evicts least recently used cached and sent files to stay bounded, never draft files", async () => {
    const draft = await storage.attachments.addDraftFile(ns, bytes(100), IMAGE);
    await storage.drafts.save(
      ns,
      { kind: "new_thread", projectId: null },
      {
        text: "",
        attachments: [draft.id],
      },
    );
    harness.clock += 1;
    const first = await download("att-1", 60);
    harness.clock += 1;
    const second = await download("att-2", 60);
    harness.clock += 1;
    await storage.attachments.read(first.id);
    harness.clock += 1;
    const third = await download("att-3", 60);
    // 100 + 60 + 60 + 60 > 250: the least recently read download goes.
    expect(await storage.attachments.get(second.id)).toMatchObject({ state: "evicted" });
    expect(await storage.attachments.read(second.id)).toBeNull();
    expect(await storage.attachments.get(first.id)).toMatchObject({ state: "cached" });
    expect(await storage.attachments.get(third.id)).toMatchObject({ state: "cached" });
    const usage = await storage.attachments.usage();
    expect(usage.bytes).toBeLessThanOrEqual(limits.attachmentTotalBytes);
    expect((await harness.files.list()).sort()).toEqual(
      [fileName(draft.id), fileName(first.id), fileName(third.id)].sort(),
    );

    // Only draft files left and still too much: adding fails instead of evicting a draft.
    const second2 = await storage.attachments.addDraftFile(ns, bytes(100), IMAGE);
    await storage.drafts.save(
      ns,
      { kind: "new_thread", projectId: "p1" },
      {
        text: "",
        attachments: [second2.id],
      },
    );
    await expect(storage.attachments.addDraftFile(ns, bytes(100), IMAGE)).rejects.toBeInstanceOf(
      AttachmentLimitError,
    );
    expect(await storage.attachments.get(draft.id)).toMatchObject({ state: "draft" });
  });

  it("cleans up after a crash in the middle of writing or deleting files", async () => {
    const kept = await storage.attachments.addDraftFile(ns, bytes(10), IMAGE);
    await storage.drafts.save(
      ns,
      { kind: "new_thread", projectId: null },
      {
        text: "",
        attachments: [kept.id],
      },
    );
    // A file attached but never saved into a draft before the crash.
    const unreferenced = await storage.attachments.addDraftFile(ns, bytes(10), IMAGE);
    // A download that was being written.
    const partial = await storage.attachments.beginDownload(ns, "att-9", 50, IMAGE);
    await partial.append(bytes(20));
    // A file whose row is gone (deleted before its file was removed).
    await harness.files.write("a999", bytes(5));

    storage = await harness.reopen(storage, { limits });
    expect(await harness.files.list()).toEqual([fileName(kept.id)]);
    expect(await storage.attachments.get(unreferenced.id)).toBeNull();
    expect(await storage.attachments.get(partial.id)).toBeNull();
    expect(await storage.attachments.read(kept.id)).toEqual(bytes(10));
  });

  it("marks a row evicted when its file has disappeared", async () => {
    const cached = await download("att-1", 40);
    await harness.files.remove(fileName(cached.id));
    storage = await harness.reopen(storage, { limits });
    // The tombstone is recorded, then pruned at the next start.
    expect(await storage.attachments.read(cached.id)).toBeNull();
    expect(await storage.attachments.findDownload(ns, "att-1")).toBeNull();
  });

  it("refuses to cache a download that ended early", async () => {
    const writer = await storage.attachments.beginDownload(ns, "att-short", 10, IMAGE);
    await writer.append(bytes(5));
    await expect(writer.commit()).rejects.toBeInstanceOf(AttachmentLimitError);
    expect(await storage.attachments.findDownload(ns, "att-short")).toBeNull();
    expect(await harness.files.list()).toEqual([]);
  });
});
