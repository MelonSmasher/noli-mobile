import type { NamespaceHandle } from "../storage/context";
import type { DraftKey } from "../storage/drafts";
import type { Storage } from "../storage/storage";
import { ManualScheduler, server, settle, TestStorage } from "../storage/testing/harness";
import { DraftLane } from "./draft-lane";

const KEY: DraftKey = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null };

describe("draft lane", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  let scheduler: ManualScheduler;
  let errors: unknown[];
  let lane: DraftLane;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits: { draftTextBytes: 64 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
    scheduler = new ManualScheduler();
    errors = [];
    lane = new DraftLane(
      KEY,
      () => storage.drafts,
      scheduler,
      (error) => errors.push(error),
    );
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("persists edits at most 500 ms after the first one and flushes on background", async () => {
    lane.save(ns, { text: "h", attachments: [] });
    await scheduler.advance(200);
    lane.save(ns, { text: "hel", attachments: [] });
    await scheduler.advance(299);
    expect(await storage.drafts.load(ns, KEY)).toBeNull();
    await scheduler.advance(1);
    await settle();
    expect(await storage.drafts.load(ns, KEY)).toMatchObject({ text: "hel" });
    lane.save(ns, { text: "hello", attachments: [] });
    await lane.flush();
    expect(await storage.drafts.load(ns, KEY)).toMatchObject({ text: "hello" });
  });

  it("runs a save that fires during a task after it, with the newest content", async () => {
    const gate = Promise.withResolvers<void>();
    const order: string[] = [];
    const task = lane.run(async () => {
      await gate.promise;
      order.push("task");
    });
    lane.save(ns, { text: "typed during the task", attachments: [] });
    await scheduler.advance(500);
    await settle();
    expect(await storage.drafts.load(ns, KEY)).toBeNull();
    // What the task leaves is the newest content.
    lane.save(ns, { text: "what the task left", attachments: [] });
    gate.resolve();
    await task;
    await lane.flush();
    expect(order).toEqual(["task"]);
    expect(await storage.drafts.load(ns, KEY)).toMatchObject({ text: "what the task left" });
  });

  it("writes nothing for a cancelled save, and reports a draft that can never be saved", async () => {
    lane.save(ns, { text: "sent", attachments: [] });
    lane.cancel();
    await scheduler.advance(600);
    await lane.flush();
    expect(await storage.drafts.load(ns, KEY)).toBeNull();
    lane.save(ns, { text: "x".repeat(65), attachments: [] });
    await lane.flush();
    expect(errors).toHaveLength(1);
    expect(await storage.drafts.load(ns, KEY)).toBeNull();
  });

  it("keeps a save that failed for the next flush unless newer content came", async () => {
    const save = storage.drafts.save.bind(storage.drafts);
    let failures = 1;
    storage.drafts.save = async (...args) => {
      if (failures-- > 0) throw new Error("disk busy");
      return save(...args);
    };
    lane.save(ns, { text: "kept", attachments: [] });
    await expect(lane.flush()).rejects.toThrow("disk busy");
    await lane.flush();
    expect(await storage.drafts.load(ns, KEY)).toMatchObject({ text: "kept" });
  });

  it("never puts back a failed save that was cancelled while it ran", async () => {
    const failing = Promise.withResolvers<void>();
    const save = storage.drafts.save.bind(storage.drafts);
    let calls = 0;
    storage.drafts.save = async (...args) => {
      if (calls++ === 0) {
        await failing.promise;
        throw new Error("disk busy");
      }
      return save(...args);
    };
    lane.save(ns, { text: "about to be deleted", attachments: [] });
    const flushing = lane.flush();
    await settle();
    // The draft is deleted (Clear cache) while its save is in flight.
    lane.cancel();
    failing.resolve();
    await expect(flushing).rejects.toThrow("disk busy");
    await lane.flush();
    expect(calls).toBe(1);
    expect(await storage.drafts.load(ns, KEY)).toBeNull();
  });
});
