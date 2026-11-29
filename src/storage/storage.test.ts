import type { NamespaceHandle } from "./context";
import type { DraftKey } from "./drafts";
import { applyShellItems, applyThreadItems, EMPTY_SHELL, type ThreadView } from "./read-models";
import type { Storage } from "./storage";
import { assistant, snapshot, threadSummary, timelineItem } from "./testing/fixtures";
import { PHONE, server, TestStorage } from "./testing/harness";

const DRAFT: DraftKey = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null };
const PNG = new Uint8Array([1, 2, 3]);

function view(position: number): ThreadView {
  const state = applyThreadItems(null, [
    snapshot(threadSummary("t1", position), [timelineItem("i1", assistant("hello"))], position),
  ]);
  if (state === null || "deleted" in state) throw new Error("unreachable");
  return state;
}

async function count(harness: TestStorage, table: string): Promise<number> {
  const row = await harness.driver!.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ${table}`,
  );
  return row?.count ?? 0;
}

describe("clear cache and forget", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  let draftFile: number;

  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open();
    ns = await storage.bindServer(server("mac-a", "server-1"));
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: view(10) }]);
    draftFile = (
      await storage.attachments.addDraftFile(ns, PNG, { name: "a.png", mimeType: "image/png" })
    ).id;
    await storage.drafts.save(ns, DRAFT, { text: "unsent words", attachments: [draftFile] });
    const writer = await storage.attachments.beginDownload(ns, "att-1", 3, {
      name: "b.png",
      mimeType: "image/png",
    });
    await writer.append(PNG);
    await writer.commit();
    await storage.operations.record(ns, "open-op", { command: "threads.archive", thread_id: "t1" });
    await storage.operations.record(ns, "done-op", {
      command: "threads.mark_read",
      thread_id: "t1",
    });
    await storage.operations.settle("done-op", { ok: true });
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("clear cache drops cached content and keeps drafts, their files and open intents", async () => {
    await storage.clearCache("keep");
    expect(await count(harness, "threads")).toBe(0);
    expect(await count(harness, "thread_items")).toBe(0);
    expect(await storage.cache.position(ns, "thread/t1")).toBeNull();
    expect(await storage.attachments.findDownload(ns, "att-1")).toBeNull();
    expect(await harness.files.list()).toEqual([`a${draftFile}`]);
    // The old handle's generation is gone: a pending write can't bring the cache back.
    expect(
      (await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: view(11) }]))
        .dropped,
    ).toBe(1);
    const current = (await storage.currentNamespace(PHONE, "mac-a"))!;
    expect(await storage.drafts.load(current, DRAFT)).toMatchObject({
      text: "unsent words",
      attachments: [draftFile],
    });
    expect(await storage.operations.get("open-op")).toMatchObject({ state: "pending" });
    expect(await storage.operations.get("done-op")).toBeNull();
  });

  it("clear cache can take drafts with it", async () => {
    await storage.clearCache("delete");
    const current = (await storage.currentNamespace(PHONE, "mac-a"))!;
    expect(await storage.drafts.load(current, DRAFT)).toBeNull();
    expect(await harness.files.list()).toEqual([]);
  });

  it("forgetting a server can keep its drafts until it is paired again", async () => {
    await storage.forgetServer(PHONE, "mac-a", "keep");
    expect(await storage.currentNamespace(PHONE, "mac-a")).toBeNull();
    expect(await count(harness, "threads")).toBe(0);
    expect(await count(harness, "operations")).toBe(0);
    expect(await storage.drafts.listRetained()).toEqual([
      expect.objectContaining({ retiredReason: "forgotten", instanceId: "mac-a" }),
    ]);
    const again = await storage.bindServer(server("mac-a", "server-1"));
    expect(again.id).toBe(ns.id);
    expect(again.generation).toBeGreaterThan(ns.generation);
    expect(await storage.drafts.load(again, DRAFT)).toMatchObject({ text: "unsent words" });
    expect(await storage.cache.loadThread(again, "t1")).toBeNull();
  });

  it("forgetting a server with its drafts leaves nothing of it", async () => {
    const other = await storage.bindServer(server("mac-b", "server-b"));
    await storage.cache.commit([{ kind: "thread", ns: other, threadId: "t1", state: view(5) }]);
    await storage.forgetServer(PHONE, "mac-a", "delete");
    expect(await count(harness, "namespaces")).toBe(1);
    expect(await count(harness, "drafts")).toBe(0);
    expect(await count(harness, "attachments")).toBe(0);
    expect(await harness.files.list()).toEqual([]);
    expect(await storage.cache.loadThread(other, "t1")).toMatchObject({ position: "5" });
  });

  it("never reuses a forgotten server's namespace id, so its late writes go nowhere", async () => {
    await storage.forgetServer(PHONE, "mac-a", "delete");
    const other = await storage.bindServer(server("mac-b", "server-b"));
    expect(other.id).not.toBe(ns.id);
    const late = await storage.cache.commit([
      { kind: "thread", ns, threadId: "t1", state: view(99) },
    ]);
    expect(late.dropped).toBe(1);
    expect(await storage.cache.loadThread(other, "t1")).toBeNull();
    await expect(storage.drafts.save(ns, DRAFT, { text: "late", attachments: [] })).rejects.toThrow(
      /cleared, forgotten or replaced/,
    );
    expect(await storage.drafts.load(other, DRAFT)).toBeNull();
  });

  it("rejects a handle whose identity does not match its namespace row", async () => {
    const forged = { ...ns, serverId: "server-other" };
    expect(
      (
        await storage.cache.commit([
          { kind: "thread", ns: forged, threadId: "t1", state: view(99) },
        ])
      ).dropped,
    ).toBe(1);
    expect(await storage.cache.loadThread(forged, "t1")).toBeNull();
    await expect(
      storage.drafts.save(forged, DRAFT, { text: "x", attachments: [] }),
    ).rejects.toThrow(/cleared, forgotten or replaced/);
  });

  it("forgetting a server with drafts kept keeps the text and files of open sends", async () => {
    const file = (
      await storage.attachments.addDraftFile(ns, PNG, { name: "s.png", mimeType: "image/png" })
    ).id;
    const key: DraftKey = { kind: "new_thread", projectId: "p9" };
    await storage.beginSend(
      ns,
      key,
      "send-1",
      {
        command: "threads.create",
        project_id: "p9",
        settings: { approval: "agent_default" },
        worktree: true,
      },
      {
        text: "in flight",
        attachments: [file],
      },
    );
    await storage.forgetServer(PHONE, "mac-a", "keep");
    const retained = await storage.drafts.listRetained();
    expect(retained).toContainEqual(
      expect.objectContaining({
        key,
        draft: expect.objectContaining({
          recoveries: [
            expect.objectContaining({
              text: "in flight",
              attachments: [file],
              recovery: expect.objectContaining({ kind: "uncertain" }),
            }),
          ],
        }),
      }),
    );
    expect(await harness.files.list()).toContain(`a${file}`);
  });
});

describe("cache usage", () => {
  it("counts what the cache holds and how big it is, and nothing after Clear cache", async () => {
    const harness = new TestStorage();
    const storage = await harness.open();
    const empty = await storage.usage();
    expect(empty).toMatchObject({
      servers: 0,
      threads: { count: 0, bytes: 0 },
      listedThreads: 0,
      downloads: { count: 0, bytes: 0 },
      drafts: 0,
    });
    // The database file exists even when empty: its size is real, not zero.
    expect(empty.databaseBytes).toBeGreaterThan(0);

    const ns = await storage.bindServer(server("mac-a", "server-1"));
    const shell = applyShellItems(EMPTY_SHELL, [
      {
        type: "snapshot",
        reason: "initial",
        position: 20,
        projects: [],
        threads: [threadSummary("t1", 1), threadSummary("t2", 1)],
      },
    ]);
    await storage.cache.commit([
      { kind: "shell", ns, view: shell.view, deletedThreads: [] },
      { kind: "thread", ns, threadId: "t1", state: view(10) },
    ]);
    const file = await storage.attachments.addDraftFile(ns, PNG, {
      name: "a.png",
      mimeType: "image/png",
    });
    await storage.drafts.save(ns, DRAFT, { text: "unsent", attachments: [file.id] });
    const writer = await storage.attachments.beginDownload(ns, "att-1", 5, {
      name: "b.png",
      mimeType: "image/png",
    });
    await writer.append(new Uint8Array(5));
    await writer.commit();
    await storage.snapshots.put(ns, "settings.preferences", { a: 1 });
    await storage.projectIcons.put(ns, "p1", {
      path: "/src/p1",
      repositoryKey: null,
      sourceHash: "a".repeat(64),
      asset: { icon: 1 },
    });
    // An authoritative "no icon" is kept but holds nothing.
    await storage.projectIcons.put(ns, "p2", {
      path: "/src/p2",
      repositoryKey: null,
      sourceHash: null,
      asset: null,
    });

    const usage = await storage.usage();
    const threadBytes = await harness.driver!.get<{ bytes: number }>(
      "SELECT bytes FROM threads WHERE thread_id = 't1'",
    );
    expect(usage).toMatchObject({
      servers: 1,
      threads: { count: 1, bytes: threadBytes!.bytes },
      listedThreads: 2,
      downloads: { count: 1, bytes: 5 },
      draftFiles: { count: 1, bytes: PNG.length },
      snapshots: { count: 1, bytes: JSON.stringify({ a: 1 }).length },
      projectIcons: { count: 1, bytes: JSON.stringify({ icon: 1 }).length },
      drafts: 1,
    });
    expect(threadBytes!.bytes).toBeGreaterThan(0);
    const pages = await harness.driver!.get<{ page_count: number }>("PRAGMA page_count");
    const pageSize = await harness.driver!.get<{ page_size: number }>("PRAGMA page_size");
    expect(usage.databaseBytes).toBe(pages!.page_count * pageSize!.page_size);

    await storage.clearCache("delete");
    expect(await storage.usage()).toMatchObject({
      servers: 1,
      threads: { count: 0, bytes: 0 },
      listedThreads: 0,
      downloads: { count: 0, bytes: 0 },
      draftFiles: { count: 0, bytes: 0 },
      snapshots: { count: 0, bytes: 0 },
      projectIcons: { count: 0, bytes: 0 },
      drafts: 0,
    });
    await storage.close();
    harness.dispose();
  });
});
