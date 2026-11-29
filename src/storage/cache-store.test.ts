import type { TimelineItem } from "@melonsmasher/noli-contracts";

import type { NamespaceHandle } from "./context";
import { applyShellItems, applyThreadItems, EMPTY_SHELL, type ThreadView } from "./read-models";
import type { Storage } from "./storage";
import {
  assistant,
  messageQueue,
  project,
  snapshot,
  threadSummary,
  timelineItem,
} from "./testing/fixtures";
import { PHONE, server, TestStorage } from "./testing/harness";
import { InjectedFailure } from "./testing/node-driver";

function threadView(
  threadId: string,
  items: TimelineItem[],
  position: number,
  title = `Thread ${threadId}`,
): ThreadView {
  const state = applyThreadItems(null, [
    snapshot(threadSummary(threadId, position, { title }), items, position, {
      before: "page-before",
      queued: messageQueue(["queued later"]),
    }),
  ]);
  if (state === null || "deleted" in state) throw new Error("unreachable");
  return state;
}

function items(prefix: string, count: number, size = 40): TimelineItem[] {
  return Array.from({ length: count }, (_, index) =>
    timelineItem(`${prefix}${index}`, assistant(`${prefix}${index} `.padEnd(size, "x"))),
  );
}

describe("cache identity", () => {
  let harness: TestStorage;
  let storage: Storage;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open();
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("keeps colliding thread and item ids of two servers apart", async () => {
    const a = await storage.bindServer(server("mac-a", "server-a", "Mac"));
    const b = await storage.bindServer(server("mac-b", "server-b", "Mac"));
    await storage.cache.commit([
      { kind: "thread", ns: a, threadId: "t1", state: threadView("t1", items("i", 3), 10, "On A") },
      { kind: "thread", ns: b, threadId: "t1", state: threadView("t1", items("i", 2), 70, "On B") },
    ]);
    const onA = await storage.cache.loadThread(a, "t1");
    const onB = await storage.cache.loadThread(b, "t1");
    expect(onA).toMatchObject({ position: "10", thread: { title: "On A" } });
    expect(onB).toMatchObject({ position: "70", thread: { title: "On B" } });
    expect(onA!.items).toHaveLength(3);
    expect(onB!.items).toHaveLength(2);

    await storage.forgetServer(PHONE, "mac-b", "delete");
    expect(await storage.cache.loadThread(a, "t1")).toMatchObject({ thread: { title: "On A" } });
    expect(await storage.currentNamespace(PHONE, "mac-b")).toBeNull();
  });

  it("keeps a renamed machine's namespace: the label is not identity", async () => {
    const before = await storage.bindServer(server("mac-a", "server-a", "Studio"));
    await storage.cache.commit([
      { kind: "thread", ns: before, threadId: "t1", state: threadView("t1", items("i", 2), 10) },
    ]);
    const after = await storage.bindServer(server("mac-a", "server-a", "Renamed"));
    expect(after).toEqual(before);
    expect(await storage.cache.position(after, "thread/t1")).toBe("10");
    expect((await storage.listServers(PHONE)).map((entry) => entry.label)).toEqual(["Renamed"]);
  });

  it("starts a new namespace when the server is reset, under the same name", async () => {
    const old = await storage.bindServer(server("mac-a", "server-1", "Studio"));
    const shell = applyShellItems(EMPTY_SHELL, [
      {
        type: "snapshot",
        reason: "initial",
        position: 900,
        projects: [project("p1")],
        threads: [threadSummary("t1", 1)],
      },
    ]).view;
    await storage.cache.commit([
      { kind: "shell", ns: old, view: shell, deletedThreads: [] },
      { kind: "thread", ns: old, threadId: "t1", state: threadView("t1", items("i", 2), 900) },
    ]);
    await storage.drafts.save(
      old,
      { kind: "thread", threadId: "t1", bindingId: null, childId: null },
      {
        text: "half-written",
        attachments: [],
      },
    );
    await storage.operations.record(old, "cmd-1", { command: "threads.archive", thread_id: "t1" });

    const fresh = await storage.bindServer(server("mac-a", "server-2", "Studio"));
    expect(fresh.id).not.toBe(old.id);
    // Positions of the old server state mean nothing to the new one.
    expect(await storage.cache.position(fresh, "shell")).toBeNull();
    expect(await storage.cache.position(fresh, "thread/t1")).toBeNull();
    expect(await storage.cache.loadShell(fresh)).toBeNull();
    // The old handle is dead: reads miss and writes are dropped.
    expect(await storage.cache.loadThread(old, "t1")).toBeNull();
    const late = await storage.cache.commit([
      { kind: "thread", ns: old, threadId: "t1", state: threadView("t1", items("i", 2), 950) },
    ]);
    expect(late).toEqual({ committed: [], dropped: 1 });
    const rows = await harness.driver!.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM threads",
    );
    expect(rows?.count).toBe(0);
    // Its intent can no longer be resolved; its draft is kept for the user.
    expect(await storage.operations.get("cmd-1")).toMatchObject({
      state: "uncertain",
      reason: "server_reset",
    });
    expect(await storage.drafts.listRetained()).toEqual([
      expect.objectContaining({
        retiredReason: "server_reset",
        draft: expect.objectContaining({ text: "half-written" }),
      }),
    ]);
  });

  it("retires every namespace of an earlier phone identity", async () => {
    const old = await storage.bindServer(server("mac-a", "server-1"));
    await storage.cache.commit([
      { kind: "thread", ns: old, threadId: "t1", state: threadView("t1", items("i", 1), 5) },
    ]);
    const next = await storage.bindServer({
      ...server("mac-a", "server-1"),
      appIdentity: "phone-2",
    });
    expect(next.id).not.toBe(old.id);
    expect(await storage.currentNamespace(PHONE, "mac-a")).toBeNull();
    expect(await storage.cache.loadThread(next, "t1")).toBeNull();
  });

  it("reads an offline server's cache by instance id alone", async () => {
    const ns = await storage.bindServer(server("mac-a", "server-1"));
    await storage.cache.commit([
      { kind: "thread", ns, threadId: "t1", state: threadView("t1", items("i", 1), 5) },
    ]);
    const restarted = await harness.reopen(storage);
    storage = restarted;
    const offline = await storage.currentNamespace(PHONE, "mac-a");
    expect(offline).toEqual(ns);
    expect(await storage.cache.loadThread(offline!, "t1")).toMatchObject({ position: "5" });
  });
});

describe("cache writes", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits: { conversations: 3 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("commits read models and positions atomically; a failed commit changes nothing", async () => {
    const first = threadView("t1", items("i", 50), 100);
    expect(
      await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: first }]),
    ).toEqual({
      committed: [{ ns: ns.id, stream: "thread/t1", position: "100" }],
      dropped: 0,
    });
    const next = applyThreadItems(first, [
      { type: "timeline", item: timelineItem("new", assistant("new")), position: 101 },
      { type: "timeline", item: { ...first.items[3]!, body: assistant("edited") }, position: 102 },
    ]);
    for (let failAt = 0; failAt < 12; failAt++) {
      harness.driver!.failAfter(failAt);
      await expect(
        storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: next }]),
      ).rejects.toBeInstanceOf(InjectedFailure);
      harness.driver!.failAfter(null);
      const stored = await storage.cache.loadThread(ns, "t1");
      expect(stored?.position).toBe("100");
      expect(stored?.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id));
    }
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: next }]);
    const stored = await storage.cache.loadThread(ns, "t1");
    expect(stored?.position).toBe("102");
    expect(stored?.items.at(-1)?.id).toBe("new");
    expect(stored?.items[3]?.body).toEqual(assistant("edited"));
  });

  it("writes only what changed after the first save", async () => {
    const first = threadView("t1", items("i", 400), 100);
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: first }]);
    const next = applyThreadItems(first, [
      { type: "timeline", item: timelineItem("new", assistant("new")), position: 101 },
    ]);
    const before = harness.driver!.statements;
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: next }]);
    // Namespace check, existence check, row upsert, one item, eviction scan, commit.
    expect(harness.driver!.statements - before).toBeLessThan(10);
    const stored = await storage.cache.loadThread(ns, "t1");
    expect(stored?.items).toHaveLength(401);
  });

  it("opens a cached thread within the bounded window and pages older items", async () => {
    const many = threadView("t1", items("i", 300, 1000), 100);
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t1", state: many }]);
    const window = await storage.cache.loadThreadWindow(ns, "t1");
    expect(window?.items).toHaveLength(75);
    expect(window?.items[0]?.id).toBe("i225");
    expect(window?.items.at(-1)?.id).toBe("i299");
    expect(window?.olderCached).toBe(225);
    expect(window?.bytes).toBeLessThanOrEqual(1024 * 1024);
    expect(window).toMatchObject({ position: "100", before: "page-before" });

    const older = await storage.cache.loadOlderItems(ns, "t1", "i225");
    expect(older?.items[0]?.id).toBe("i150");
    expect(older?.items.at(-1)?.id).toBe("i224");
    expect(older?.olderCached).toBe(150);

    // Large items: the byte budget binds before the row budget, and at least one row is shown.
    const large = threadView("t2", items("big", 10, 400 * 1024), 100);
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t2", state: large }]);
    const bounded = await storage.cache.loadThreadWindow(ns, "t2");
    expect(bounded?.items.map((item) => item.id)).toEqual(["big8", "big9"]);
    const huge = threadView("t3", items("huge", 2, 2 * 1024 * 1024), 100);
    await storage.cache.commit([{ kind: "thread", ns, threadId: "t3", state: huge }]);
    expect((await storage.cache.loadThreadWindow(ns, "t3"))?.items).toHaveLength(1);
  });

  it("evicts least recently used conversations, with their positions, but never pinned ones", async () => {
    storage.cache.pin(ns, "t0");
    for (let index = 0; index < 5; index++) {
      harness.clock += 1000;
      await storage.cache.commit([
        {
          kind: "thread",
          ns,
          threadId: `t${index}`,
          state: threadView(`t${index}`, items("i", 2), 10 + index),
        },
      ]);
    }
    harness.clock += 1000;
    // Kept so far: pinned t0 and the newest t3, t4. Reading t3 makes t4 the oldest.
    expect(await storage.cache.loadThread(ns, "t3")).not.toBeNull();
    await storage.cache.commit([
      { kind: "thread", ns, threadId: "t5", state: threadView("t5", items("i", 2), 20) },
    ]);
    const remaining = await harness.driver!.all<{ thread_id: string }>(
      "SELECT thread_id FROM threads ORDER BY thread_id",
    );
    expect(remaining.map((row) => row.thread_id)).toEqual(["t0", "t3", "t5"]);
    expect(await storage.cache.position(ns, "thread/t2")).toBeNull();
    const orphans = await harness.driver!.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM thread_items WHERE thread_id NOT IN ('t0', 't3', 't5')",
    );
    expect(orphans?.count).toBe(0);
  });

  it("drops a deleted thread's conversation and every later write for it", async () => {
    await storage.cache.commit([
      { kind: "thread", ns, threadId: "t1", state: threadView("t1", items("i", 2), 10) },
      {
        kind: "child_history",
        ns,
        threadId: "t1",
        bindingId: "binding-1",
        childId: "agent-1",
        history: { pages: [{ agent_id: "agent-1", text: "child output", spans: [] }] },
      },
    ]);
    expect(await storage.cache.loadChildren(ns, "t1", "binding-1")).toMatchObject({
      children: { "agent-1": { pages: [{ text: "child output" }] } },
    });
    const shell = applyShellItems(EMPTY_SHELL, [
      {
        type: "snapshot",
        reason: "initial",
        position: 20,
        projects: [],
        threads: [threadSummary("t1", 1)],
      },
      { type: "thread_deleted", thread_id: "t1", position: 21 },
    ]);
    await storage.cache.commit([
      { kind: "shell", ns, view: shell.view, deletedThreads: shell.deletedThreads },
    ]);
    expect(await storage.cache.loadThread(ns, "t1")).toBeNull();
    expect(await storage.cache.loadChildren(ns, "t1", "binding-1")).toBeNull();
    const late = await storage.cache.commit([
      { kind: "thread", ns, threadId: "t1", state: threadView("t1", items("i", 2), 30) },
    ]);
    expect(late.dropped).toBe(1);
    expect(await storage.cache.loadThread(ns, "t1")).toBeNull();
  });

  it("reloads a shell exactly and removes rows that left it", async () => {
    const start = applyShellItems(EMPTY_SHELL, [
      {
        type: "snapshot",
        reason: "initial",
        position: 1,
        projects: [project("p1"), project("p2")],
        threads: [threadSummary("t1", 1), threadSummary("t2", 1)],
      },
    ]).view;
    await storage.cache.commit([{ kind: "shell", ns, view: start, deletedThreads: [] }]);
    const loaded = await storage.cache.loadShell(ns);
    const next = applyShellItems(loaded!.view, [
      { type: "thread_removed", thread_id: "t2", position: 2 },
      { type: "project", project: project("p3"), position: 3 },
    ]).view;
    await storage.cache.commit([{ kind: "shell", ns, view: next, deletedThreads: [] }]);
    const reloaded = await storage.cache.loadShell(ns);
    expect([...reloaded!.view.threads.keys()]).toEqual(["t1"]);
    expect([...reloaded!.view.projects.keys()].sort()).toEqual(["p1", "p2", "p3"]);
    expect(reloaded).toMatchObject({ savedMs: harness.clock, view: { position: "3" } });
  });

  it("does not acknowledge a position whose conversation the same commit evicted", async () => {
    harness.dispose();
    harness = new TestStorage();
    storage = await harness.open({ limits: { conversations: 1 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
    storage.cache.pin(ns, "t0");
    await storage.cache.commit([
      { kind: "thread", ns, threadId: "t0", state: threadView("t0", items("i", 1), 5) },
    ]);
    const receipt = await storage.cache.commit([
      { kind: "thread", ns, threadId: "t1", state: threadView("t1", items("i", 1), 6) },
    ]);
    expect(receipt.committed).toEqual([]);
    expect(await storage.cache.position(ns, "thread/t1")).toBeNull();
  });

  it("writes the last state when one batch changes a read model twice", async () => {
    const start = applyShellItems(EMPTY_SHELL, [
      { type: "snapshot", reason: "initial", position: 1, projects: [project("a")], threads: [] },
    ]).view;
    await storage.cache.commit([{ kind: "shell", ns, view: start, deletedThreads: [] }]);
    const added = applyShellItems(start, [
      { type: "project", project: project("b"), position: 2 },
    ]).view;
    const removed = applyShellItems(added, [
      { type: "project_removed", project_id: "b", position: 3 },
    ]).view;
    await storage.cache.commit([
      { kind: "shell", ns, view: added, deletedThreads: [] },
      { kind: "shell", ns, view: removed, deletedThreads: [] },
    ]);
    const stored = await storage.cache.loadShell(ns);
    expect([...stored!.view.projects.keys()]).toEqual(["a"]);
    expect(stored!.view.position).toBe("3");
  });
});
