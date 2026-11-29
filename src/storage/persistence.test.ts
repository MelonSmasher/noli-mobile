import type { CacheChange, CacheStore, CommitReceipt } from "./cache-store";
import { toPosition } from "./position";
import type { NamespaceHandle } from "./context";
import { CachePersistence, SlidingQueue } from "./persistence";
import { applyThreadItems, EMPTY_SHELL, type ThreadView } from "./read-models";
import type { Storage } from "./storage";
import { assistant, snapshot, threadSummary, timelineItem } from "./testing/fixtures";
import { ManualScheduler, server, TestStorage } from "./testing/harness";
import { InjectedFailure } from "./testing/node-driver";

describe("sliding queue", () => {
  let scheduler: ManualScheduler;
  let writes: { at: number; batch: [string, number][] }[];
  let failNext: Error | null;
  let queue: SlidingQueue<string, number>;
  beforeEach(() => {
    scheduler = new ManualScheduler();
    writes = [];
    failNext = null;
    queue = new SlidingQueue<string, number>({
      delayMs: 500,
      cooldownMs: 10_000,
      scheduler,
      persist: async (batch) => {
        if (failNext) {
          const error = failNext;
          failNext = null;
          throw error;
        }
        writes.push({ at: scheduler.now(), batch: [...batch.entries()] });
      },
    });
  });

  it("writes only the latest value, 500 ms after the first change", async () => {
    for (let value = 1; value <= 100; value++) {
      queue.set("thread", value);
      await scheduler.advance(4);
    }
    // 100 changes over 400 ms: one write, at 500 ms, of the last value.
    await scheduler.advance(100);
    expect(writes).toEqual([{ at: 500, batch: [["thread", 100]] }]);
  });

  it("cools down 10 s after a write instead of debouncing", async () => {
    queue.set("thread", 1);
    await scheduler.advance(500);
    for (let second = 1; second <= 30; second++) {
      queue.set("thread", 1 + second);
      queue.set("shell", second);
      await scheduler.advance(1000);
    }
    // Steady changes every second: a write every 10 s, each of the latest values.
    expect(writes.map((write) => write.at)).toEqual([500, 10_500, 20_500, 30_500]);
    expect(writes[1]!.batch).toEqual([
      ["thread", 11],
      ["shell", 10],
    ]);
    expect(writes[3]!.batch).toEqual([
      ["thread", 31],
      ["shell", 30],
    ]);
  });

  it("flushes at once on background, ignoring delay and cooldown", async () => {
    queue.set("thread", 1);
    await scheduler.advance(500);
    queue.set("thread", 2);
    await queue.flush();
    expect(writes.map((write) => [write.at, write.batch])).toEqual([
      [500, [["thread", 1]]],
      [500, [["thread", 2]]],
    ]);
    expect(queue.size).toBe(0);
    // Nothing left: the cooldown timer writes nothing more.
    await scheduler.advance(20_000);
    expect(writes).toHaveLength(2);
  });

  it("keeps a failed write pending, superseded by newer values, and retries after the cooldown", async () => {
    const errors: unknown[] = [];
    queue = new SlidingQueue<string, number>({
      delayMs: 500,
      cooldownMs: 10_000,
      scheduler,
      onError: (error) => errors.push(error),
      persist: async (batch) => {
        if (failNext) {
          const error = failNext;
          failNext = null;
          throw error;
        }
        writes.push({ at: scheduler.now(), batch: [...batch.entries()] });
      },
    });
    failNext = new Error("disk full");
    queue.set("thread", 1);
    queue.set("shell", 1);
    await scheduler.advance(500);
    expect(errors).toHaveLength(1);
    queue.set("thread", 2);
    await scheduler.advance(10_000);
    expect(writes).toEqual([
      {
        at: 10_500,
        batch: [
          ["thread", 2],
          ["shell", 1],
        ],
      },
    ]);
  });

  it("stays bounded by the number of keys while nothing is written", async () => {
    const { promise: blocked, resolve: release } = Promise.withResolvers<void>();
    const slow = new SlidingQueue<string, number>({
      delayMs: 500,
      cooldownMs: 10_000,
      scheduler,
      persist: () => blocked,
    });
    slow.set("thread", 0);
    await scheduler.advance(500);
    for (let value = 1; value < 10_000; value++) slow.set(`thread-${value % 3}`, value);
    expect(slow.size).toBe(3);
    release();
  });
});

describe("cache persistence", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  let scheduler: ManualScheduler;
  let receipts: CommitReceipt[];
  let persistence: CachePersistence;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open();
    ns = await storage.bindServer(server("mac-a", "server-1"));
    scheduler = new ManualScheduler();
    receipts = [];
    persistence = new CachePersistence(storage.cache, {
      scheduler,
      onCommitted: (receipt) => receipts.push(receipt),
      onError: () => undefined,
    });
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  function at(position: number, previous: ThreadView | null = null): ThreadView {
    const state = previous
      ? applyThreadItems(previous, [
          {
            type: "timeline",
            item: timelineItem(`i${position}`, assistant(`${position}`)),
            position,
          },
        ])
      : applyThreadItems(null, [snapshot(threadSummary("t1", position), [], position)]);
    if (state === null || "deleted" in state) throw new Error("unreachable");
    return state;
  }

  it("acknowledges a position only after it is committed with its items", async () => {
    let view = at(1);
    for (let position = 2; position <= 50; position++) {
      view = at(position, view);
      persistence.thread(ns, "t1", view);
    }
    expect(receipts).toEqual([]);
    harness.driver!.failAfter(3);
    await scheduler.advance(500);
    // The commit failed: no acknowledgement, nothing stored.
    expect(receipts).toEqual([]);
    expect(await storage.cache.position(ns, "thread/t1")).toBeNull();
    await scheduler.advance(10_000);
    expect(receipts).toEqual([
      { committed: [{ ns: ns.id, stream: "thread/t1", position: "50" }], dropped: 0 },
    ]);
    const stored = await storage.cache.loadThread(ns, "t1");
    expect(stored?.position).toBe("50");
    expect(stored?.items).toHaveLength(49);
  });

  it("flushes on background and reports a failed flush", async () => {
    persistence.thread(ns, "t1", at(7));
    harness.driver!.failAfter(0);
    await expect(persistence.flush()).rejects.toBeInstanceOf(InjectedFailure);
    expect(persistence.pending).toBe(1);
    await persistence.flush();
    expect(await storage.cache.position(ns, "thread/t1")).toBe("7");
  });

  describe("writes in flight", () => {
    function gated() {
      const calls: { batch: ReadonlyMap<string, unknown>; settle: (error?: Error) => void }[] = [];
      const persist = (batch: ReadonlyMap<string, unknown>) => {
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        calls.push({
          batch: new Map(batch),
          settle: (error) => (error ? reject(error) : resolve()),
        });
        return promise;
      };
      return { calls, persist };
    }

    it("does not bring back a value cancelled while its failing write was in flight", async () => {
      const scheduler = new ManualScheduler();
      const { calls, persist } = gated();
      const queue = new SlidingQueue<string, unknown>({
        delayMs: 500,
        cooldownMs: 10_000,
        scheduler,
        persist,
        onError: () => undefined,
      });
      queue.set("draft", "old text");
      await scheduler.advance(500);
      expect(calls).toHaveLength(1);
      queue.delete("draft");
      calls[0]!.settle(new Error("disk full"));
      await scheduler.advance(20_000);
      expect(calls).toHaveLength(1);
      expect(queue.size).toBe(0);
    });

    it("keeps a failed shell's thread deletions when a newer shell is waiting", async () => {
      const scheduler = new ManualScheduler();
      const commits: CacheChange[][] = [];
      let fail = true;
      const { promise: gate, resolve: open } = Promise.withResolvers<void>();
      const store = {
        commit: async (changes: readonly CacheChange[]) => {
          commits.push([...changes]);
          if (fail) {
            fail = false;
            await gate;
            throw new Error("disk full");
          }
          return { committed: [], dropped: 0 };
        },
      } as unknown as CacheStore;
      const persistence = new CachePersistence(store, { scheduler, onError: () => undefined });
      const ns = { id: 1, generation: 1, appIdentity: "p", instanceId: "i", serverId: "s" };
      persistence.shell(ns, { ...EMPTY_SHELL, position: toPosition(2) }, ["t1"]);
      await scheduler.advance(500);
      persistence.shell(ns, { ...EMPTY_SHELL, position: toPosition(3) }, []);
      open();
      await scheduler.advance(20_000);
      expect(commits).toHaveLength(2);
      expect(commits[1]).toEqual([
        expect.objectContaining({ kind: "shell", deletedThreads: ["t1"] }),
      ]);
    });
  });
});
