import type { LiveState, StreamRequest, ThreadItem } from "@melonsmasher/noli-contracts";
import { progressAge } from "@melonsmasher/noli-presentation/timeline";

import type { StatusSnapshot } from "../../modules/noli-runtime";
import { ClientError, createFacadeClient } from "../../modules/noli-runtime/src/client";
import { MeshError } from "../../modules/noli-runtime/src/errors";
import {
  assistant,
  IDLE_LIVE,
  snapshot,
  threadSummary,
  timelineItem,
} from "../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../storage/testing/harness";
import type { Storage } from "../storage/storage";
import { AppData, NETWORK_SETTLE_MS } from "./app-data";
import type { Clock } from "./observable";
import { FacadeDouble } from "./testing/facade-double";

const PHONE = "phone-1";
const MAC = "mac";

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

interface Harness {
  data: AppData;
  storage: Storage;
  double: FacadeDouble;
  clock: TestClock;
}

const store = new Set<TestStorage>();
const errors: unknown[] = [];
afterAll(() => {
  for (const test of store) test.dispose();
});

async function start(
  test: TestStorage,
  double: FacadeDouble,
  limits: { streamsPerServer?: number } = {},
): Promise<Harness> {
  const clock = new TestClock();
  let storage: Storage | null = null;
  const status = { status: { instance_id: PHONE } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => {
      storage = await test.open();
      return { storage, discarded: null };
    },
    clock,
    limits,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: (error) => errors.push(error),
  });
  await data.start();
  await settle();
  return { data, storage: storage!, double, clock };
}

const item = (id: string, text = `reply ${id}`) => timelineItem(id, assistant(text));
const summary = (revision: number) => threadSummary("t1", revision);

/** Thread positions and item ids as stored in SQLite, read synchronously (as at an acknowledgement). */
function stored(test: TestStorage): { position: string; ids: string[] } | null {
  const row = test
    .driver!.db.prepare(
      `SELECT t.position, t.item_index FROM threads t JOIN namespaces n ON n.id = t.ns
       WHERE n.retired_ms IS NULL AND t.thread_id = 't1'`,
    )
    .get() as { position: string; item_index: string } | undefined;
  if (!row) return null;
  return {
    position: row.position,
    ids: (JSON.parse(row.item_index) as [string, number][]).map(([id]) => id),
  };
}

async function openThread(h: Harness) {
  const slot = h.data.thread(MAC, "t1")!;
  const release = h.data.acquire(slot);
  await settle();
  return { slot, release, streamId: h.double.latest("thread", "t1") };
}

describe("durable thread streams", () => {
  it("acknowledges a batch only after its items and checkpoint are committed together", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const atAck: (ReturnType<typeof stored> & { applied: string })[] = [];
    double.onAck = (applied) => {
      const row = stored(test);
      if (row) atAck.push({ ...row, applied });
    };
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    expect(double.opens.at(-1)).toMatchObject({
      request: { stream: "thread", thread_id: "t1" },
      from: null,
    });
    double.send(streamId, "thread", [snapshot(summary(10), [item("a"), item("b")], 10)], 10);
    await settle();
    double.send(streamId, "thread", [{ type: "timeline", item: item("c"), position: 12 }], 12);
    await settle();
    // Each acknowledgement found its batch's items and checkpoint already in SQLite.
    expect(atAck.map(({ applied, position, ids }) => [applied, position, ids])).toEqual([
      ["1", "10", ["a", "b"]],
      ["2", "12", ["a", "b", "c"]],
    ]);
    expect(slot.state.get()).toMatchObject({ source: "live", liveness: "live" });
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    await h.data.stop();
  });

  it("resumes after a restart from the committed checkpoint and keeps duplicate and late frames idempotent", async () => {
    const test = new TestStorage();
    store.add(test);
    let double = new FacadeDouble();
    let h = await start(test, double);
    let opened = await openThread(h);
    double.send(opened.streamId, "thread", [snapshot(summary(10), [item("a"), item("b")], 10)], 10);
    await settle();
    // Delivered but never committed: the process dies before the next batch commits.
    test.driver!.failAfter(0);
    double.send(
      opened.streamId,
      "thread",
      [{ type: "timeline", item: item("c"), position: 11 }],
      11,
    );
    await settle();
    expect(stored(test)).toEqual({ position: "10", ids: ["a", "b"] });
    await h.data.stop().catch(() => undefined);

    double = new FacadeDouble();
    h = await start(test, double);
    opened = await openThread(h);
    // A new process resumes from what it committed, not from what it received.
    expect(double.opens.at(-1)?.from).toEqual({ server_id: "srv-1", after: "10" });
    // First paint is the cache.
    expect(opened.slot.state.get()).toMatchObject({ source: "cache" });
    expect(opened.slot.state.get().items.map((entry) => entry.id)).toEqual(["a", "b"]);
    const replay: ThreadItem[] = [
      { type: "timeline", item: item("c"), position: 11 },
      // Sent again (a late duplicate), and an edit of an earlier item.
      { type: "timeline", item: item("c"), position: 11 },
      { type: "timeline", item: item("a", "edited"), position: 13 },
      { type: "synced", position: 13 },
    ];
    double.send(opened.streamId, "thread", replay, 13);
    await settle();
    expect(stored(test)).toEqual({ position: "13", ids: ["a", "b", "c"] });
    const state = opened.slot.state.get();
    expect(state.items.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(state.items[0]!.body).toEqual(assistant("edited"));
    expect(state).toMatchObject({ synced: true, source: "live" });
    await h.data.stop();
  });

  it("starts over with a snapshot when the machine answers as another server", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("old")], 10)], 10);
    await settle();
    double.changeServer("srv-2");
    await settle();
    // Nothing of the old server is shown or kept under the new one, and the
    // stream was reopened without a resume point.
    expect(slot.state.get().items).toEqual([]);
    const reopened = double.latest("thread", "t1");
    expect(reopened).not.toBe(streamId);
    expect(double.opens.at(-1)?.from).toBeNull();
    double.send(reopened, "thread", [snapshot(summary(3), [item("new")], 3)], 3);
    await settle();
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["new"]);
    expect(stored(test)).toEqual({ position: "3", ids: ["new"] });
    // Late envelopes of the old attempt (no checkpoint, or the stream's end)
    // change neither the new view nor its stored row.
    double.send(streamId, "thread", [
      { type: "live", event: { event: "editor_text", text: "from the old server" } },
    ]);
    double.end(streamId, { reason: "completed" });
    await settle();
    expect(slot.state.get()).toMatchObject({ deleted: false, editorText: null });
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["new"]);
    expect(stored(test)).toEqual({ position: "3", ids: ["new"] });
    const namespaces = test
      .driver!.db.prepare("SELECT server_id, retired_reason FROM namespaces ORDER BY id")
      .all();
    expect(namespaces).toEqual([
      { server_id: "srv-1", retired_reason: "server_reset" },
      { server_id: "srv-2", retired_reason: null },
    ]);
    await h.data.stop();
  });
});

describe("sharing, the cap and the idle cache", () => {
  it("shares one stream between screens and parks the oldest subscription beyond the cap", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double, { streamsPerServer: 2 });
    const shell = h.data.shell(MAC)!;
    const releaseShell = h.data.acquire(shell);
    const first = h.data.thread(MAC, "t1")!;
    const releaseA = h.data.acquire(first);
    const releaseA2 = h.data.acquire(first);
    await settle();
    expect(double.opens).toHaveLength(2);
    double.send(double.latest("shell"), "shell", [{ type: "synced", position: 5 }], 5);
    await settle();
    const second = h.data.thread(MAC, "t2")!;
    const releaseB = h.data.acquire(second);
    await settle();
    // The shell (oldest) made room for the newest subscription.
    expect(double.closes).toEqual(["1"]);
    expect(shell.state.get().liveness).toBe("paused");
    expect(double.opens.map((open) => (open.request as { stream: string }).stream)).toEqual([
      "shell",
      "thread",
      "thread",
    ]);
    releaseB();
    await settle();
    // A freed slot resumes the parked stream from where it was.
    expect(double.opens.at(-1)).toMatchObject({
      request: { stream: "shell" },
      from: { server_id: "srv-1", after: "5" },
    });
    releaseA();
    expect(double.closes).not.toContain(double.latest("thread", "t1"));
    releaseA2();
    releaseShell();
    await h.data.stop();
  });

  it("keeps a stream open and live when one screen hands it to the next in the same tick", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, release, streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("a")], 10)], 10);
    await settle();
    expect(slot.state.get().liveness).toBe("live");
    const liveness: string[] = [];
    const unsubscribe = slot.state.subscribe(() => liveness.push(slot.state.get().liveness));
    // The conversation loses focus and the Session sheet mounts in one commit.
    release();
    const releaseSheet = h.data.acquire(slot);
    await settle();
    expect(double.closes).not.toContain(streamId);
    const threadOpens = () =>
      double.opens.filter((open) => (open.request as { stream: string }).stream === "thread");
    expect(threadOpens()).toHaveLength(1);
    expect(slot.state.get().liveness).toBe("live");
    expect(liveness).not.toContain("idle");
    // A release nobody follows still closes the stream.
    releaseSheet();
    await settle();
    expect(double.closes).toContain(streamId);
    expect(slot.state.get().liveness).toBe("idle");
    unsubscribe();
    await h.data.stop();
  });

  it("resumes from the idle cache within five minutes and asks for a snapshot after", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    let opened = await openThread(h);
    double.send(opened.streamId, "thread", [snapshot(summary(10), [item("a")], 10)], 10);
    await settle();
    opened.release();
    await h.clock.advance(4 * 60 * 1000);
    opened = await openThread(h);
    expect(double.opens.at(-1)?.from).toEqual({ server_id: "srv-1", after: "10" });
    expect(opened.slot.state.get().items.map((entry) => entry.id)).toEqual(["a"]);
    opened.release();
    await h.clock.advance(5 * 60 * 1000 + 1);
    opened = await openThread(h);
    expect(double.opens.at(-1)?.from).toBeNull();
    opened.release();
    await h.data.stop();
  });
});

describe("escape-hatch streams", () => {
  const TERMINAL = { stream: "terminal", terminal_id: "term-1" } as unknown as StreamRequest;

  it("rejects with the facade's own error when the stream can't open", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    double.openError = JSON.stringify({
      class: "capability",
      code: "feature.unsupported",
      message: "This server has no terminal stream.",
    });
    const liveness: [string, string | null][] = [];
    const opening = h.data.streams.open(MAC, TERMINAL, {
      onEnvelope: () => undefined,
      onLiveness: (state, error) => liveness.push([state, error?.code ?? null]),
    });
    // The owner falls back on it (the terminal's polling path on old servers).
    await expect(opening).rejects.toBeInstanceOf(ClientError);
    await expect(opening).rejects.toMatchObject({
      error: { class: "capability", code: "feature.unsupported" },
    });
    expect(liveness.at(-1)).toEqual(["failed", "feature.unsupported"]);
    // Nothing of it is left in the session: a later open works.
    double.openError = null;
    const handle = await h.data.streams.open(MAC, TERMINAL, { onEnvelope: () => undefined });
    handle.close();
    await h.data.stop();
  });

  it("tells the owner its stream stopped and releases it so it can reopen", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    // The shell and one terminal: a raw slot left behind would block the reopen.
    const h = await start(test, double, { streamsPerServer: 2 });
    const stops: MeshError[] = [];
    await h.data.streams.open(MAC, TERMINAL, {
      onEnvelope: () => undefined,
      onStopped: (error) => stops.push(error),
    });
    const first = double.latest("terminal");
    double.stopConsumer();
    await settle();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBeInstanceOf(MeshError);
    expect(stops[0]!.code).toBe("cancelled");
    const envelopes: string[] = [];
    const handle = await h.data.streams.open(MAC, TERMINAL, {
      onEnvelope: (envelope) => {
        envelopes.push(envelope.streamId);
      },
      onStopped: (error) => stops.push(error),
    });
    const second = double.latest("terminal");
    expect(second).not.toBe(first);
    double.end(second, { reason: "completed" });
    await settle();
    expect(envelopes).toEqual([second]);
    // An end the owner saw itself is not reported again as a stop.
    expect(stops).toHaveLength(1);
    handle.close();
    await h.data.stop();
  });
});

describe("mutations through the journal", () => {
  const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;

  it("restores a refused send as a recovered draft with the reason", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(
        Object.assign(
          new Error(
            '{"class":"conflict","code":"revision.stale","message":"The thread moved on."}',
          ),
          { code: "client_error" },
        ),
      );
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    const outcome = await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
      expected: 10,
    });
    await settle();
    expect(outcome).toMatchObject({ state: "failed", error: { code: "revision.stale" } });
    expect(draft.state.get()?.recoveries).toEqual([
      expect.objectContaining({
        text: "Ship it",
        recovery: expect.objectContaining({ kind: "rejected", code: "conflict/revision.stale" }),
      }),
    ]);
    // The journal holds identifiers only: no prompt text anywhere in it.
    const journal = JSON.stringify(test.driver!.db.prepare("SELECT * FROM operations").all());
    expect(journal).not.toContain("Ship it");
    await h.data.stop();
  });

  it("settles a lost result after a restart from the receipt and never resends it", async () => {
    const test = new TestStorage();
    store.add(test);
    let double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(Object.assign(new Error("The view went away."), { code: "cancelled" }));
    let h = await start(test, double);
    const outcome = await h.data.mutate(MAC, {
      command: "queued.remove",
      thread_id: "t1",
      id: "q1",
      expected_revision: 4,
    });
    expect(outcome).toMatchObject({ state: "unresolved" });
    await h.data.stop();

    double = new FacadeDouble();
    double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    h = await start(test, double);
    await settle();
    expect(double.calls.filter((call) => call.kind === "dispatch")).toEqual([]);
    expect(double.calls.filter((call) => call.kind === "status")).toHaveLength(1);
    expect(h.data.operations.get()).toEqual([
      expect.objectContaining({ commandId: outcome.commandId, state: "not_received" }),
    ]);
    await h.data.stop();
  });
});

describe("review regressions", () => {
  const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;

  it("closes a stream whose commit failed before acknowledging, and reopens it from the committed checkpoint", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("a")], 10)], 10);
    await settle();
    test.driver!.failAfter(0);
    double.send(streamId, "thread", [{ type: "timeline", item: item("b"), position: 11 }], 11);
    await settle();
    // The failed batch (2) is acknowledged only after its stream was closed,
    // and the stream resumes after what SQLite holds, not what it received.
    const closed = double.events.indexOf(`close:${streamId}`);
    expect(closed).toBeGreaterThanOrEqual(0);
    expect(closed).toBeLessThan(double.events.indexOf("ack:2"));
    expect(double.opens.at(-1)?.from).toEqual({ server_id: "srv-1", after: "10" });
    expect(stored(test)).toEqual({ position: "10", ids: ["a"] });
    // The server sends 11 again on the reopened stream; it is committed once.
    const reopened = double.latest("thread", "t1");
    double.send(reopened, "thread", [{ type: "timeline", item: item("b"), position: 11 }], 11);
    await settle();
    expect(stored(test)).toEqual({ position: "11", ids: ["a", "b"] });
    await h.data.stop();
  });

  it("settles an expired result through the receipt instead of rejecting the send", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(
        Object.assign(
          new Error(
            '{"class":"conflict","code":"command.result_expired","message":"It finished, but its result is no longer available."}',
          ),
          { code: "client_error" },
        ),
      );
    double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "result_expired", succeeded: true } });
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    const outcome = await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
    });
    await settle();
    expect(outcome).toMatchObject({ state: "succeeded", result: null });
    expect(draft.state.get()?.recoveries ?? []).toEqual([]);
    expect(await h.storage.operations.get(outcome.commandId)).toMatchObject({
      state: "succeeded",
      resultPruned: true,
    });
    await h.data.stop();
  });

  it("drops a late envelope of a superseded server instead of rebinding backwards", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("old")], 10)], 10);
    await settle();
    double.changeServer("srv-2");
    await settle();
    const reopened = double.latest("thread", "t1");
    expect(reopened).not.toBe(streamId);
    double.send(reopened, "thread", [snapshot(summary(3), [item("new")], 3)], 3);
    await settle();
    // An envelope checkpointed by the old server arrives late on the current
    // stream, racing the machines snapshot.
    double.serverId = "srv-1";
    double.send(reopened, "thread", [{ type: "timeline", item: item("late"), position: 12 }], 12);
    double.serverId = "srv-2";
    await settle();
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["new"]);
    expect(stored(test)).toEqual({ position: "3", ids: ["new"] });
    const current = test
      .driver!.db.prepare("SELECT server_id FROM namespaces WHERE retired_ms IS NULL")
      .all();
    expect(current).toEqual([{ server_id: "srv-2" }]);
    await h.data.stop();
  });

  it("shows a send settled by its receipt in a composer with unsaved text", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(Object.assign(new Error("The view went away."), { code: "cancelled" }));
    double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("first message");
    await h.clock.advance(600);
    const outcome = await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "first message",
      attachments: [],
      delivery: "prompt",
    });
    expect(outcome.state).toBe("unresolved");
    // The user keeps typing; the receipt then settles the first send.
    draft.setText("second thought");
    await h.clock.advance(5000);
    await settle();
    expect(draft.state.get()).toMatchObject({
      text: "second thought",
      recoveries: [
        expect.objectContaining({
          text: "first message",
          recovery: expect.objectContaining({ kind: "not_received" }),
        }),
      ],
    });
    await h.data.stop();
  });

  /** A draft holding one refused send, kept as a recovery ("Ship it"). */
  async function withRecovery() {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(
        Object.assign(
          new Error('{"class":"conflict","code":"revision.stale","message":"Moved on."}'),
          { code: "client_error" },
        ),
      );
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
    });
    await settle();
    const recovery = draft.state.get()!.recoveries[0]!;
    return { test, h, draft, recovery, double };
  }

  /** Holds `method` of `target` (before or after it runs) until the returned gate opens. */
  function hold<T extends object>(target: T, method: keyof T, when: "before" | "after" = "before") {
    const gate = Promise.withResolvers<void>();
    const original = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
    (target[method] as unknown) = async (...args: unknown[]) => {
      if (when === "before") await gate.promise;
      const result = await original(...args);
      if (when === "after") await gate.promise;
      return result;
    };
    return gate;
  }

  it("keeps both the restored send and text typed while the restore ran", async () => {
    const { test, h, draft, recovery } = await withRecovery();
    const gate = hold(h.storage.drafts, "restoreRecovery");
    const restoring = draft.restoreRecovery(recovery.id);
    await settle();
    draft.setText("typed during the restore");
    gate.resolve();
    await restoring;
    await settle();
    expect(draft.state.get()).toMatchObject({
      text: "Ship it\n\ntyped during the restore",
      recoveries: [],
    });
    await h.clock.advance(600);
    const row = test.driver!.db.prepare("SELECT text FROM drafts").get();
    expect(row).toEqual({ text: "Ship it\n\ntyped during the restore" });
    await h.data.stop();
  });

  it("keeps a restored send's files when a save timer fires while the restore is pending", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const refused = () =>
      Promise.reject(
        Object.assign(
          new Error('{"class":"conflict","code":"revision.stale","message":"Moved on."}'),
          { code: "client_error" },
        ),
      );
    double.dispatchResult = refused;
    const h = await start(test, double);
    errors.length = 0;
    const draft = h.data.draft(MAC, key);
    const sent = await draft.addAttachment({
      name: "sent.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2]),
    });
    draft.setText("Ship it");
    await h.clock.advance(600);
    await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [sent.id],
      delivery: "prompt",
    });
    await settle();
    const recovery = draft.state.get()!.recoveries[0]!;
    expect(recovery.attachments).toEqual([sent.id]);
    const kept = await draft.addAttachment({
      name: "kept.png",
      mimeType: "image/png",
      bytes: new Uint8Array([3]),
    });
    await h.clock.advance(600);
    // The restore commits, then its result waits; meanwhile the composer is
    // typed into and its save timer fires.
    const gate = hold(h.storage.drafts, "restoreRecovery", "after");
    const restoring = draft.restoreRecovery(recovery.id);
    await settle();
    draft.setText("and this");
    await h.clock.advance(600);
    gate.resolve();
    await restoring;
    await settle();
    await h.clock.advance(600);
    await h.data.flush();
    expect(errors).toEqual([]);
    expect(draft.state.get()).toMatchObject({
      text: "Ship it\n\nand this",
      attachments: [sent.id, kept.id],
      recoveries: [],
    });
    expect(test.driver!.db.prepare("SELECT text, attachments FROM drafts").get()).toEqual({
      text: "Ship it\n\nand this",
      attachments: JSON.stringify([sent.id, kept.id]),
    });
    expect(await h.data.attachments.read(sent.id)).toEqual(new Uint8Array([1, 2]));
    expect(await h.data.attachments.read(kept.id)).toEqual(new Uint8Array([3]));
    // And they can be sent.
    double.dispatchResult = async () => JSON.stringify({ command: "turns.send" });
    const outcome = await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it\n\nand this",
      attachments: [sent.id, kept.id],
      delivery: "prompt",
    });
    expect(outcome.state).toBe("succeeded");
    expect(errors).toEqual([]);
    await h.data.stop();
  });

  it("keeps the restored send when typing follows the restore at once", async () => {
    const { test, h, draft, recovery } = await withRecovery();
    // A reload after the restore would wait here, with the composer typed into.
    const gate = hold(h.storage.drafts, "load");
    const restoring = draft.restoreRecovery(recovery.id);
    await settle();
    draft.setText(`${draft.state.get()?.text ?? ""} and more`);
    gate.resolve();
    await restoring;
    await settle();
    expect(draft.state.get()).toMatchObject({ text: "Ship it and more", recoveries: [] });
    await h.clock.advance(600);
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({
      text: "Ship it and more",
    });
    await h.data.stop();
  });

  it("keeps the new server's text when a restore fails because the server changed", async () => {
    const { test, h, draft, recovery, double } = await withRecovery();
    errors.length = 0;
    const gate = hold(h.storage.drafts, "restoreRecovery");
    const restoring = draft.restoreRecovery(recovery.id);
    await settle();
    double.changeServer("srv-2");
    await settle();
    draft.setText("for the new server");
    gate.resolve();
    await expect(restoring).rejects.toThrow();
    await h.clock.advance(600);
    await settle();
    expect(draft.state.get()).toMatchObject({ text: "for the new server" });
    const rows = test
      .driver!.db.prepare(
        `SELECT n.server_id, d.text FROM drafts d JOIN namespaces n ON n.id = d.ns ORDER BY n.id`,
      )
      .all();
    expect(rows).toEqual([{ server_id: "srv-2", text: "for the new server" }]);
    await h.data.stop();
  });

  it("moves a draft onto its own key without waiting on itself", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    const draft = h.data.draft(MAC, key);
    draft.setText("stays");
    await h.data.moveDraft(MAC, key, { ...key });
    await h.data.flush();
    expect(draft.state.get()).toMatchObject({ text: "stays" });
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({ text: "stays" });
    await h.data.stop();
  });

  it("keeps text typed while a recovery is discarded", async () => {
    const { test, h, draft, recovery } = await withRecovery();
    const gate = hold(h.storage.drafts, "discardRecovery");
    const discarding = draft.discardRecovery(recovery.id);
    await settle();
    draft.setText("a fresh start");
    gate.resolve();
    await discarding;
    await settle();
    expect(draft.state.get()).toMatchObject({ text: "a fresh start", recoveries: [] });
    await h.clock.advance(600);
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({
      text: "a fresh start",
    });
    await h.data.stop();
  });

  it("drops old-attempt events already queued when the server change arrives", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("old")], 10)], 10);
    await settle();
    // One batch: the new server's first envelope on the old stream, then
    // events of the old attempt queued behind it.
    double.serverId = "srv-2";
    double.send(streamId, "thread", [snapshot(summary(3), [item("x")], 3)], 3);
    double.send(streamId, "thread", [
      { type: "live", event: { event: "editor_text", text: "queued behind" } },
    ]);
    double.end(streamId, { reason: "completed" });
    await settle();
    const reopened = double.latest("thread", "t1");
    expect(reopened).not.toBe(streamId);
    double.send(reopened, "thread", [snapshot(summary(3), [item("new")], 3)], 3);
    await settle();
    expect(slot.state.get()).toMatchObject({ deleted: false, editorText: null });
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["new"]);
    expect(stored(test)).toEqual({ position: "3", ids: ["new"] });
    await h.data.stop();
  });

  it("forgets the old server's grants when a stream reports its replacement first", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const TASKS = ["tasks@1", "forge.reads@1", "forge.approvals@1", "forge.accounts@1"];
    let state: "connected" | "reconnecting" = "connected";
    let features = TASKS;
    const connected = double.machinesJson.bind(double);
    double.machinesJson = () => {
      const json = JSON.parse(connected()) as { machines: { state: Record<string, unknown> }[] };
      for (const machine of json.machines) {
        machine.state =
          state === "connected"
            ? { ...machine.state, features }
            : { state: "reconnecting", attempt: 1, code: "transport", reason: "No route" };
      }
      return JSON.stringify(json);
    };
    const h = await start(test, double);
    const entry = () => h.data.servers.peek().find((server) => server.machineId === MAC)!;
    const { streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("old")], 10)], 10);
    await settle();
    expect(entry()).toMatchObject({ serverId: "srv-1", features: TASKS, lastFeatures: TASKS });
    const generation = entry().connectionGeneration;
    expect(generation).toBeGreaterThan(0);
    // Away from the same server, its grants are kept.
    state = "reconnecting";
    double.changeServer("srv-1");
    await settle();
    expect(entry()).toMatchObject({ online: false, features: [], lastFeatures: TASKS });
    // A replacement answers on the thread stream before any machines snapshot names it...
    double.serverId = "srv-2";
    double.send(streamId, "thread", [snapshot(summary(3), [item("x")], 3)], 3);
    await settle();
    // ...and the next snapshot still has the machine away: nothing it granted is known.
    double.changeServer("srv-2");
    await settle();
    expect(entry()).toMatchObject({ serverId: "srv-2", online: false, lastFeatures: [] });
    // When the replacement connects, its own grants are the ones kept (here without Tasks).
    state = "connected";
    features = ["forge.reads@1"];
    double.changeServer("srv-2");
    await settle();
    expect(entry()).toMatchObject({ serverId: "srv-2", lastFeatures: ["forge.reads@1"] });
    // Connecting again is a new connection generation; another snapshot of it is not.
    expect(entry().connectionGeneration).toBe(generation + 1);
    double.changeServer("srv-2");
    await settle();
    expect(entry().connectionGeneration).toBe(generation + 1);
    state = "reconnecting";
    double.changeServer("srv-2");
    await settle();
    expect(entry()).toMatchObject({ online: false, lastFeatures: ["forge.reads@1"] });
    await h.data.stop();
  });

  it("keeps the incoming grants when the machines snapshot reports the replacement", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    let features = ["tasks@1"];
    const connected = double.machinesJson.bind(double);
    double.machinesJson = () => {
      const json = JSON.parse(connected()) as { machines: { state: Record<string, unknown> }[] };
      for (const machine of json.machines) machine.state = { ...machine.state, features };
      return JSON.stringify(json);
    };
    const h = await start(test, double);
    const entry = () => h.data.servers.peek().find((server) => server.machineId === MAC)!;
    expect(entry()).toMatchObject({ serverId: "srv-1", lastFeatures: ["tasks@1"] });
    features = ["forge.reads@1"];
    double.changeServer("srv-2");
    await settle();
    expect(entry()).toMatchObject({ serverId: "srv-2", lastFeatures: ["forge.reads@1"] });
    await h.data.stop();
  });

  it("counts a reconnect seen only as a new session to the same server", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const entry = () => h.data.servers.peek().find((server) => server.machineId === MAC)!;
    const generation = entry().connectionGeneration;
    expect(entry()).toMatchObject({ online: true, serverId: "srv-1" });
    // Negative control: another snapshot of the same session is the same connection.
    double.reconnectSession("session-1");
    await settle();
    expect(entry().connectionGeneration).toBe(generation);
    // connected(srv-1, session-1) → connected(srv-1, session-2), no disconnect between.
    double.reconnectSession("session-2");
    await settle();
    expect(entry()).toMatchObject({ online: true, serverId: "srv-1" });
    expect(entry().connectionGeneration).toBe(generation + 1);
    await h.data.stop();
  });

  it("keeps text typed while a send's dispatch is outstanding", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const answered = Promise.withResolvers<string>();
    double.dispatchResult = () => answered.promise;
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("first");
    await h.clock.advance(600);
    const sending = h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "first",
      attachments: [],
      delivery: "prompt",
    });
    // The send clears the composer once its intent is durable.
    while (double.calls.every((call) => call.kind !== "dispatch")) await settle();
    expect(draft.state.get()?.text ?? "").toBe("");
    // Typed while the dispatch is outstanding, before the 500 ms save.
    draft.setText("next");
    answered.resolve(JSON.stringify({ command: "turns.send" }));
    await expect(sending).resolves.toMatchObject({ state: "succeeded" });
    await settle();
    expect(draft.state.get()?.text).toBe("next");
    await h.clock.advance(600);
    expect(draft.state.get()?.text).toBe("next");
    await h.data.stop();
  });

  it("never lets hydration overwrite an edit made while it was loading", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    draft.setText("typed before the load finished");
    await settle();
    expect(draft.state.get()?.text).toBe("typed before the load finished");
    // A reconcile's reload (as after a reconnect) leaves an unsaved edit alone.
    h.data.draftThreadIds(MAC);
    await settle();
    expect(draft.state.get()?.text).toBe("typed before the load finished");
    await h.data.stop();
  });

  it("starts a mounted draft over when its server's namespace changes", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    errors.length = 0;
    const draft = h.data.draft(MAC, key);
    draft.setText("for the old server");
    await draft.addAttachment({ name: "a.png", mimeType: "image/png", bytes: new Uint8Array([1]) });
    await h.clock.advance(600);
    double.changeServer("srv-2");
    await settle();
    // Nothing of the old namespace's draft (text or files) is carried over.
    expect(draft.state.get()).toBeNull();
    draft.setText("for the new server");
    await h.clock.advance(600);
    expect(errors).toEqual([]);
    const rows = test
      .driver!.db.prepare(
        `SELECT n.server_id, d.text, d.attachments FROM drafts d JOIN namespaces n ON n.id = d.ns
         ORDER BY n.id`,
      )
      .all();
    expect(rows).toEqual([
      { server_id: "srv-1", text: "for the old server", attachments: "[1]" },
      { server_id: "srv-2", text: "for the new server", attachments: "[]" },
    ]);
    await h.data.stop();
  });

  it("reopens open streams without a checkpoint after Clear cache", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    double.send(streamId, "thread", [snapshot(summary(10), [item("a")], 10)], 10);
    await settle();
    await h.data.clearCache({ drafts: "keep" });
    await settle();
    expect(double.closes).toContain(streamId);
    const reopened = double.latest("thread", "t1");
    expect(reopened).not.toBe(streamId);
    expect(double.opens.at(-1)?.from).toBeNull();
    double.send(reopened, "thread", [snapshot(summary(12), [item("a"), item("b")], 12)], 12);
    await settle();
    expect(slot.state.get().items.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(stored(test)).toEqual({ position: "12", ids: ["a", "b"] });
    await h.data.stop();
  });

  it("rejects a download cancelled during its last chunk and keeps nothing", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.native.call = async () =>
      JSON.stringify({
        command: "attachments.read",
        result: { data: "aGk=", offset: "0", total: "2" },
      });
    const h = await start(test, double);
    const controller = new AbortController();
    const download = h.data.attachments.download(
      MAC,
      { threadId: "t1", attachmentId: "x", name: "hi.txt", mimeType: "text/plain" },
      { signal: controller.signal, onProgress: () => controller.abort() },
    );
    await expect(download).rejects.toMatchObject({ name: "AbortError" });
    const kept = test
      .driver!.db.prepare("SELECT count(*) AS n FROM attachments WHERE state = 'cached'")
      .get();
    expect(kept).toEqual({ n: 0 });
    await h.data.stop();
  });
});

describe("Clear cache report", () => {
  const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
  const count = (test: TestStorage, table: string) =>
    (test.driver!.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("rejects with every row in place when its transaction doesn't commit", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    await h.data.snapshots.put(MAC, "usage", { total: 1 });
    const draft = h.data.draft(MAC, key);
    draft.setText("saved");
    await h.clock.advance(600);
    // Typed just before: its pending save is dropped for the delete.
    draft.setText("saved, and typed after");
    const transaction = test.driver!.transaction.bind(test.driver!);
    let failures = 1;
    test.driver!.transaction = (async (work: Parameters<typeof transaction>[0]) => {
      if (failures-- > 0) throw new Error("disk I/O error");
      return transaction(work);
    }) as typeof transaction;
    await expect(h.data.clearCache({ drafts: "delete" })).rejects.toThrow("disk I/O error");
    expect(count(test, "snapshots")).toBe(1);
    // Nothing was deleted, and what was typed is saved after all.
    await h.clock.advance(600);
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({
      text: "saved, and typed after",
    });
    await h.data.stop();
  });

  it("counts the files it couldn't remove", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    const draft = h.data.draft(MAC, key);
    await draft.addAttachment({ name: "a.png", mimeType: "image/png", bytes: new Uint8Array([1]) });
    await h.clock.advance(600);
    test.files.remove = async () => {
      throw new Error("busy");
    };
    const report = await h.data.clearCache({ drafts: "delete" });
    expect(report).toEqual({ filesLeft: 1, refreshError: null });
    expect(count(test, "attachments")).toBe(0);
    await h.data.stop();
  });

  it("resolves with the refresh's error once the clearing committed", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    await h.data.snapshots.put(MAC, "usage", { total: 1 });
    h.storage.currentNamespace = async () => {
      throw new Error("refresh failed");
    };
    const report = await h.data.clearCache({ drafts: "keep" });
    expect(report.filesLeft).toBe(0);
    expect(report.refreshError?.message).toBe("refresh failed");
    expect(count(test, "snapshots")).toBe(0);
    await h.data.stop();
  });

  it("reports a composer that failed to reload after the clearing", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    errors.length = 0;
    const draft = h.data.draft(MAC, key);
    draft.setText("kept");
    await h.clock.advance(600);
    await settle();
    const load = h.storage.drafts.load.bind(h.storage.drafts);
    h.storage.drafts.load = async () => {
      throw new Error("draft reload failed");
    };
    const report = await h.data.clearCache({ drafts: "keep" });
    expect(report.refreshError?.message).toBe("draft reload failed");
    h.storage.drafts.load = load;
    // Handled here: never an unhandled rejection or a second report.
    await settle();
    expect(errors).toEqual([]);
    await h.data.stop();
  });

  it("tells features a clearing committed before it refreshes, and never one that didn't", async () => {
    const test = new TestStorage();
    store.add(test);
    const h = await start(test, new FacadeDouble());
    const heard: number[] = [];
    h.data.cacheCleared.subscribe(() => heard.push(h.data.cacheCleared.get()));
    const transaction = test.driver!.transaction.bind(test.driver!);
    let failures = 1;
    test.driver!.transaction = (async (work: Parameters<typeof transaction>[0]) => {
      if (failures-- > 0) throw new Error("disk I/O error");
      return transaction(work);
    }) as typeof transaction;
    await expect(h.data.clearCache({ drafts: "keep" })).rejects.toThrow("disk I/O error");
    expect(h.data.cacheCleared.peek()).toBe(0);
    expect(heard).toEqual([]);
    // The refresh after the commit already sees the count: a save a feature
    // makes during it can tell it belongs to the cleared cache.
    const currentNamespace = h.storage.currentNamespace.bind(h.storage);
    const duringRefresh: number[] = [];
    h.storage.currentNamespace = async (...args) => {
      duringRefresh.push(h.data.cacheCleared.peek());
      return currentNamespace(...args);
    };
    await h.data.clearCache({ drafts: "keep" });
    expect(duringRefresh).toEqual([1]);
    expect(heard).toEqual([1]);
    await h.data.stop();
  });
});

describe("operations owned by drafts", () => {
  it("finds a new thread's create after a restart, follows the draft to its thread and settles by receipt", async () => {
    const test = new TestStorage();
    store.add(test);
    let double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(Object.assign(new Error("The view went away."), { code: "cancelled" }));
    let h = await start(test, double);
    const fresh = { kind: "new_thread", projectId: "p1" } as const;
    const draft = h.data.draft(MAC, fresh);
    draft.setText("Build the thing");
    await h.clock.advance(600);
    const created = await h.data.mutate(
      MAC,
      {
        command: "threads.create",
        project_id: "p1",
        worktree: false,
        settings: { approval: "agent_default", model: "m" },
      },
      { owner: fresh },
    );
    expect(created.state).toBe("unresolved");
    await h.data.stop();

    // After a restart the composer finds what its draft has in flight.
    double = new FacadeDouble();
    double.statusResult = async () => JSON.stringify({ state: "running" });
    h = await start(test, double);
    const owned = await h.data.ownedOperations(MAC, fresh);
    expect(owned).toEqual([
      expect.objectContaining({
        commandId: created.commandId,
        kind: "threads.create",
        owner: fresh,
      }),
    ]);
    // The receipt says it succeeded: settled, never dispatched again.
    double.statusResult = async () =>
      JSON.stringify({
        state: "succeeded",
        result: { command: "threads.create", result: { id: "t9" } },
      });
    const settled = await h.data.operationStatus(created.commandId);
    expect(settled.record.state).toBe("succeeded");
    expect(settled.result).toMatchObject({ command: "threads.create" });
    expect(double.calls.filter((call) => call.kind === "dispatch")).toEqual([]);
    // The draft moves to the created thread, and so does what it owns.
    const thread = { kind: "thread", threadId: "t9", bindingId: null, childId: null } as const;
    await h.data.moveDraft(MAC, fresh, thread);
    expect(await h.data.ownedOperations(MAC, fresh)).toEqual([]);
    expect(await h.data.ownedOperations(MAC, thread)).toEqual([
      expect.objectContaining({ commandId: created.commandId, state: "succeeded" }),
    ]);
    // Kept through Clear cache (drafts kept) until the composer dismisses it.
    await h.data.clearCache({ drafts: "keep" });
    expect(await h.data.ownedOperations(MAC, thread)).toHaveLength(1);
    await h.data.dismiss(created.commandId);
    expect(await h.data.ownedOperations(MAC, thread)).toEqual([]);
    await h.data.stop();
  });

  const fresh = { kind: "new_thread", projectId: "p1" } as const;
  const create = {
    command: "threads.create",
    project_id: "p1",
    worktree: false,
    settings: { approval: "agent_default", model: "m" },
  } as const;
  const created = JSON.stringify({
    state: "succeeded",
    result: { command: "threads.create", result: { id: "t9" } },
  });

  it("settles once when the receipt answers before the dispatch returns", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const dispatch = Promise.withResolvers<string>();
    double.dispatchResult = () => dispatch.promise;
    double.statusResult = async () => created;
    const h = await start(test, double);
    errors.length = 0;
    const mutating = h.data.mutate(MAC, create, { owner: fresh });
    await settle();
    const [operation] = await h.data.ownedOperations(MAC, fresh);
    // The composer remounts and asks while the create is still out.
    const asked = await h.data.operationStatus(operation!.commandId);
    expect(asked.record.state).toBe("succeeded");
    expect(asked.result).toMatchObject({ command: "threads.create" });
    dispatch.resolve(JSON.stringify({ command: "threads.create", result: { id: "t9" } }));
    expect(await mutating).toMatchObject({ state: "succeeded" });
    expect(errors).toEqual([]);
    expect(await h.data.ownedOperations(MAC, fresh)).toEqual([
      expect.objectContaining({ state: "succeeded" }),
    ]);
    await h.data.stop();
  });

  it("keeps the dispatch's outcome when the receipt answers after it", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const status = Promise.withResolvers<string>();
    const dispatch = Promise.withResolvers<string>();
    double.dispatchResult = () => dispatch.promise;
    double.statusResult = () => status.promise;
    const h = await start(test, double);
    errors.length = 0;
    const mutating = h.data.mutate(MAC, create, { owner: fresh });
    await settle();
    const [operation] = await h.data.ownedOperations(MAC, fresh);
    const asking = h.data.operationStatus(operation!.commandId);
    await settle();
    dispatch.resolve(JSON.stringify({ command: "threads.create", result: { id: "t9" } }));
    expect(await mutating).toMatchObject({ state: "succeeded" });
    // A receipt taken while it still ran arrives late: it can't move it back.
    status.resolve(JSON.stringify({ state: "running" }));
    const asked = await asking;
    expect(asked.record.state).toBe("succeeded");
    expect(asked.result).toBeNull();
    expect(errors).toEqual([]);
    await h.data.stop();
  });

  it("reconciles a send's receipt while the composer is typed into", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(Object.assign(new Error("The view went away."), { code: "cancelled" }));
    const h = await start(test, double);
    const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    const sent = await h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
    });
    expect(sent.state).toBe("unresolved");
    const status = Promise.withResolvers<string>();
    double.statusResult = () => status.promise;
    const asking = h.data.operationStatus(sent.commandId);
    await settle();
    draft.setText("typed while the receipt was asked");
    status.resolve(
      JSON.stringify({
        state: "failed",
        error: { class: "conflict", code: "revision.stale", message: "Moved on." },
      }),
    );
    expect((await asking).record.state).toBe("failed");
    await settle();
    expect(draft.state.get()).toMatchObject({
      text: "typed while the receipt was asked",
      recoveries: [
        expect.objectContaining({
          text: "Ship it",
          recovery: expect.objectContaining({ kind: "rejected" }),
        }),
      ],
    });
    await h.clock.advance(600);
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({
      text: "typed while the receipt was asked",
    });
    expect(await h.data.ownedOperations(MAC, key)).toEqual([
      expect.objectContaining({ commandId: sent.commandId, state: "failed" }),
    ]);
    await h.data.stop();
  });

  it("keeps asking about an operation a status query found running until it settles", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    double.dispatchResult = () =>
      Promise.reject(Object.assign(new Error("The view went away."), { code: "cancelled" }));
    double.statusResult = async () => JSON.stringify({ state: "running" });
    const h = await start(test, double);
    const outcome = await h.data.mutate(MAC, create, { owner: fresh });
    expect(outcome.state).toBe("unresolved");
    // The remounted composer asks first: still running.
    expect((await h.data.operationStatus(outcome.commandId)).record.state).toBe("pending");
    double.statusResult = async () => created;
    for (let i = 0; i < 3; i++) await h.clock.advance(5_000);
    await settle();
    expect(await h.data.ownedOperations(MAC, fresh)).toEqual([
      expect.objectContaining({ commandId: outcome.commandId, state: "succeeded" }),
    ]);
    expect(double.calls.filter((call) => call.kind === "dispatch")).toHaveLength(1);
    await h.data.stop();
  });

  it("keeps a receipt's never-received when the dispatch then succeeds", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const dispatch = Promise.withResolvers<string>();
    double.dispatchResult = () => dispatch.promise;
    double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    const h = await start(test, double);
    const mutating = h.data.mutate(MAC, create, { owner: fresh });
    await settle();
    const [operation] = await h.data.ownedOperations(MAC, fresh);
    expect((await h.data.operationStatus(operation!.commandId)).record.state).toBe("not_received");
    dispatch.resolve(JSON.stringify({ command: "threads.create", result: { id: "t9" } }));
    // The journal's outcome is what the caller hears, not a contradicting success.
    expect(await mutating).toEqual({ state: "unresolved", commandId: operation!.commandId });
    expect(h.data.operations.peek()).toEqual([
      expect.objectContaining({ commandId: operation!.commandId, state: "not_received" }),
    ]);
    await h.data.stop();
  });

  it("keeps a send recovered after a server change when its dispatch then succeeds", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const dispatch = Promise.withResolvers<string>();
    double.dispatchResult = () => dispatch.promise;
    double.statusResult = async () =>
      JSON.stringify({
        state: "uncertain",
        reason: { kind: "server_changed", server_id: "srv-2" },
      });
    const h = await start(test, double);
    const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    const sending = h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
    });
    await settle();
    const [operation] = await h.data.ownedOperations(MAC, key);
    expect((await h.data.operationStatus(operation!.commandId)).record.state).toBe("uncertain");
    dispatch.resolve(JSON.stringify({ command: "turns.send" }));
    expect(await sending).toEqual({ state: "unresolved", commandId: operation!.commandId });
    await settle();
    // The recovered send stays, with the journal's reason, for an informed retry.
    expect(draft.state.get()?.recoveries).toEqual([
      expect.objectContaining({
        text: "Ship it",
        recovery: expect.objectContaining({ kind: "uncertain" }),
      }),
    ]);
    expect(h.data.operations.peek()).toEqual([
      expect.objectContaining({ commandId: operation!.commandId, state: "uncertain" }),
    ]);
    await h.data.stop();
  });
});

describe("send", () => {
  it("keeps text typed right after the send was called, and doesn't send it", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
    const draft = h.data.draft(MAC, key);
    draft.setText("Ship it");
    await h.clock.advance(600);
    const sending = h.data.send(MAC, {
      threadId: "t1",
      draftKey: key,
      text: "Ship it",
      attachments: [],
      delivery: "prompt",
    });
    // Before the send's first await resolves.
    draft.setText("Ship it, and one more thing");
    expect(await sending).toMatchObject({ state: "succeeded" });
    await settle();
    const [, call] = double.calls.find((entry) => entry.kind === "dispatch")!.payload as [
      unknown,
      { command: { text: string } },
    ];
    expect(call.command.text).toBe("Ship it");
    expect(draft.state.get()?.text).toBe("Ship it, and one more thing");
    await h.clock.advance(600);
    expect(test.driver!.db.prepare("SELECT text FROM drafts").get()).toEqual({
      text: "Ship it, and one more thing",
    });
    await h.data.stop();
  });
});

describe("composer contract", () => {
  const key = { kind: "thread", threadId: "t1", bindingId: null, childId: null } as const;

  it("tells a draft still loading from one loaded with nothing saved", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const draft = h.data.draft(MAC, key);
    // Synchronously after the handle is made: not read yet.
    expect(draft.loaded.peek()).toBe(false);
    expect(draft.state.peek()).toBeNull();
    await settle();
    // Read: nothing saved.
    expect(draft.loaded.peek()).toBe(true);
    expect(draft.state.peek()).toBeNull();
    // Another server: the new namespace's draft is not read yet, then is.
    const gate = Promise.withResolvers<void>();
    const load = h.storage.drafts.load.bind(h.storage.drafts);
    h.storage.drafts.load = async (...args) => {
      await gate.promise;
      return load(...args);
    };
    double.changeServer("srv-2");
    await settle();
    expect(draft.loaded.peek()).toBe(false);
    gate.resolve();
    await settle();
    expect(draft.loaded.peek()).toBe(true);
    await h.data.stop();
  });

  it("gives a live event the binding its batch's snapshot brought", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    const seen: [string, string | null][] = [];
    slot.onEvent((event, context) => {
      if (event.event === "editor_text") seen.push([event.text, context.bindingId]);
    });
    double.send(
      streamId,
      "thread",
      [
        snapshot({ ...summary(10), binding_id: "binding-1" }, [item("a")], 10),
        { type: "live", event: { event: "editor_text", text: "for the bound composer" } },
      ],
      10,
    );
    await settle();
    expect(seen).toEqual([["for the bound composer", "binding-1"]]);
    await h.data.stop();
  });
});

describe("live progress receipt", () => {
  it("records each new live state's receipt before it is published (desktop's store does)", async () => {
    const test = new TestStorage();
    store.add(test);
    const double = new FacadeDouble();
    const h = await start(test, double);
    const { slot, streamId } = await openThread(h);
    const live = (observed: number) =>
      ({
        ...IDLE_LIVE,
        progress_ms: 1_000,
        progress_observed_ms: observed,
      }) as LiveState;
    double.send(
      streamId,
      "thread",
      [snapshot(summary(10), [], 10), { type: "live_state", live: live(61_000) }],
      10,
    );
    await settle();
    const first = slot.state.peek().live!;
    // Readable at once: no render needs to observe it first.
    expect(progressAge(first, performance.now())).toBeGreaterThanOrEqual(60_000);
    double.send(streamId, "thread", [{ type: "live_state", live: live(71_000) }], 11);
    await settle();
    const second = slot.state.peek().live!;
    expect(second).not.toBe(first);
    expect(progressAge(second, performance.now())).toBeGreaterThanOrEqual(70_000);
    await h.data.stop();
  });
});

describe("reconnect wakeups", () => {
  /** A machine on its longest backoff step: the next retry is 5 minutes away. */
  const backingOff = {
    state: "reconnecting",
    attempt: 10,
    code: "mesh.unavailable",
    reason: "Not answering",
    retry_in_ms: "300000",
  };
  /** What the facade reports while the phone's node is stopped: no timer, it waits to be woken. */
  const nodeStopped = { state: "failed", code: "mesh.offline", reason: "Tailscale is offline" };

  /** The data layer with its foreground, mesh status and network under the test's control. */
  async function startWired(double: FacadeDouble) {
    const test = new TestStorage();
    store.add(test);
    const clock = new TestClock();
    let active: ((active: boolean) => void) | null = null;
    let network: (() => void) | null = null;
    const statusListeners = new Set<(snapshot: StatusSnapshot) => void>();
    let seq = 1;
    const meshStatus = (state: string) =>
      ({ seq: String(seq), status: { instance_id: PHONE, state } }) as unknown as StatusSnapshot;
    let latest = meshStatus("online");
    const data = new AppData({
      client: createFacadeClient(double.native),
      status: {
        latest: () => latest,
        subscribe: (listener) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      },
      lifecycle: {
        subscribe: (listener) => {
          active = listener;
          return () => {
            active = null;
          };
        },
      },
      network: {
        subscribe: (listener) => {
          network = listener;
          return () => {
            network = null;
          };
        },
      },
      openStorage: async () => ({ storage: await test.open(), discarded: null }),
      clock,
      randomBytes: (count) => new Uint8Array(count).fill(7),
      onError: (error) => errors.push(error),
    });
    await data.start();
    await settle();
    return {
      data,
      clock,
      async foreground(value: boolean) {
        active!(value);
        await settle();
      },
      async mesh(state: string) {
        seq++;
        latest = meshStatus(state);
        for (const listener of statusListeners) listener(latest);
        await settle();
      },
      async networkChanged() {
        network!();
        await settle();
      },
      async machine(state: Record<string, unknown> | null) {
        double.setConnection(state);
        await settle();
      },
    };
  }

  const pcConnected = {
    state: "connected",
    server: { server_id: "pc" },
    session: { method: "paired_key", session_id: "pc-session" },
  };

  it("wakes every machine as soon as the app returns to the foreground", async () => {
    const double = new FacadeDouble();
    const w = await startWired(double);
    await w.machine(backingOff);
    double.setOther(pcConnected);
    await settle();
    await w.foreground(false);
    expect(double.wakes).toEqual([]);
    await w.foreground(true);
    // At once, not after the 5-minute step: no time has passed on the clock.
    // The client decides which of them retries (NoliClient::wake).
    expect(double.wakes).toEqual([MAC, "pc"]);
    expect(double.reconnects).toEqual([]);
    await w.data.stop();
  });

  it("wakes every machine once each time the node comes back online", async () => {
    const double = new FacadeDouble();
    const w = await startWired(double);
    await w.foreground(false);
    await w.mesh("suspended");
    await w.machine(nodeStopped);
    // The foreground wake can run before the native resume: the client holds
    // or drops it, and the node reaching online wakes again.
    await w.foreground(true);
    expect(double.wakes).toEqual([MAC]);
    await w.mesh("starting");
    expect(double.wakes).toEqual([MAC]);
    await w.mesh("online");
    expect(double.wakes).toEqual([MAC, MAC]);
    // Another online snapshot (a peer came and went) wakes nothing more.
    await w.mesh("online");
    expect(double.wakes).toEqual([MAC, MAC]);
    await w.data.stop();
  });

  it("wakes every machine once a burst of network changes settles", async () => {
    const double = new FacadeDouble();
    const w = await startWired(double);
    await w.machine(backingOff);
    for (let change = 0; change < 3; change++) {
      await w.networkChanged();
      await w.clock.advance(NETWORK_SETTLE_MS / 2);
    }
    expect(double.wakes).toEqual([]);
    await w.clock.advance(NETWORK_SETTLE_MS);
    expect(double.wakes).toEqual([MAC]);
    await w.data.stop();
  });

  it("wakes nothing in the background, where the node is suspended", async () => {
    const double = new FacadeDouble();
    const w = await startWired(double);
    await w.machine(backingOff);
    // A change just before leaving: its wake is dropped with the foreground.
    await w.networkChanged();
    await w.foreground(false);
    await w.clock.advance(NETWORK_SETTLE_MS);
    await w.networkChanged();
    await w.clock.advance(NETWORK_SETTLE_MS);
    await w.mesh("suspended");
    await w.mesh("online");
    await w.clock.advance(60 * 60 * 1000);
    expect(double.wakes).toEqual([]);
    await w.data.stop();
  });

  it("leaves a terminal failure to the client's wake and retries it only on the user's reconnect", async () => {
    const double = new FacadeDouble();
    const w = await startWired(double);
    await w.machine({ state: "failed", code: "mesh.denied", reason: "Refused" });
    await w.foreground(false);
    await w.foreground(true);
    await w.networkChanged();
    await w.clock.advance(NETWORK_SETTLE_MS);
    // Automatic triggers only ever wake (the client never redials a denied
    // machine for one); no automatic trigger reconnects.
    expect(double.wakes).toEqual([MAC, MAC]);
    expect(double.reconnects).toEqual([]);
    await w.data.reconnect(MAC);
    expect(double.reconnects).toEqual([MAC]);
    await w.data.stop();
  });
});
