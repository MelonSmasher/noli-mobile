import type { UiCommand } from "@melonsmasher/noli-contracts";

import type { NamespaceHandle } from "./context";
import { DraftTooLargeError, type DraftKey } from "./drafts";
import type { Storage } from "./storage";
import { server, TestStorage } from "./testing/harness";

const ROOT: DraftKey = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null };
const CHILD: DraftKey = {
  kind: "thread",
  threadId: "t1",
  bindingId: "binding-1",
  childId: "agent-7",
};
const OTHER_BINDING: DraftKey = { ...ROOT, bindingId: "binding-2" };
const NEW_THREAD: DraftKey = { kind: "new_thread", projectId: "p1" };
const STANDALONE: DraftKey = { kind: "new_thread", projectId: null };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

describe("drafts", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits: { draftTextBytes: 64 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("keeps root, child, binding and new-thread drafts apart and survives a restart", async () => {
    const keys = [ROOT, CHILD, OTHER_BINDING, NEW_THREAD, STANDALONE];
    for (const [index, key] of keys.entries()) {
      await storage.drafts.save(ns, key, { text: `draft ${index}`, attachments: [] });
    }
    storage = await harness.reopen(storage, { limits: { draftTextBytes: 64 } });
    for (const [index, key] of keys.entries()) {
      expect(await storage.drafts.load(ns, key)).toMatchObject({ text: `draft ${index}` });
    }
    expect(await storage.drafts.list(ns)).toHaveLength(5);
  });

  it("deletes an emptied draft and bounds the text", async () => {
    await storage.drafts.save(ns, ROOT, { text: "something", attachments: [] });
    await storage.drafts.save(ns, ROOT, { text: "", attachments: [] });
    expect(await storage.drafts.load(ns, ROOT)).toBeNull();
    await expect(
      storage.drafts.save(ns, ROOT, { text: "é".repeat(33), attachments: [] }),
    ).rejects.toBeInstanceOf(DraftTooLargeError);
  });

  it("gives a draft typed before the agent started to its first binding", async () => {
    const early: DraftKey = { kind: "thread", threadId: "t1", bindingId: null, childId: null };
    await storage.drafts.save(ns, early, { text: "typed early", attachments: [] });
    await storage.drafts.associateBinding(ns, "t1", "binding-1");
    expect(await storage.drafts.load(ns, early)).toBeNull();
    expect(await storage.drafts.load(ns, ROOT)).toMatchObject({ text: "typed early" });
  });

  it("references attachment files and deletes those no draft uses any more", async () => {
    const file = await storage.attachments.addDraftFile(ns, PNG, {
      name: "shot.png",
      mimeType: "image/png",
    });
    await storage.drafts.save(ns, ROOT, { text: "see image", attachments: [file.id] });
    expect(await storage.attachments.read(file.id)).toEqual(PNG);
    await storage.drafts.save(ns, ROOT, { text: "see image", attachments: [] });
    expect(await storage.attachments.get(file.id)).toBeNull();
    expect(await harness.files.list()).toEqual([]);
    const other = await storage.bindServer(server("mac-b", "server-b"));
    const foreign = await storage.attachments.addDraftFile(other, PNG, {
      name: "x.png",
      mimeType: "image/png",
    });
    await expect(
      storage.drafts.save(ns, ROOT, { text: "x", attachments: [foreign.id] }),
    ).rejects.toThrow(/this server's draft attachments/);
  });

  it("does not collect a file attached to a draft whose save is still pending", async () => {
    const pending = await storage.attachments.addDraftFile(ns, PNG, {
      name: "new.png",
      mimeType: "image/png",
    });
    // Another draft saves before this one's delayed save runs.
    await storage.drafts.save(ns, CHILD, { text: "other", attachments: [] });
    expect(await storage.attachments.get(pending.id)).toMatchObject({ state: "draft" });
    await storage.drafts.save(ns, ROOT, { text: "with file", attachments: [pending.id] });
    expect(await storage.attachments.read(pending.id)).toEqual(PNG);
  });
});

describe("sending a draft", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits: { draftTextBytes: 64 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  async function beginSend(commandId: string, text: string, attachments: number[] = []) {
    const command: UiCommand = {
      command: "turns.send",
      delivery: "prompt",
      thread_id: "t1",
      turn_id: `turn-${commandId}`,
      text,
    };
    await storage.beginSend(ns, ROOT, commandId, command, { text, attachments });
  }

  it("clears the draft while the send is open and drops it once accepted", async () => {
    const file = await storage.attachments.addDraftFile(ns, PNG, {
      name: "a.png",
      mimeType: "image/png",
    });
    await storage.drafts.save(ns, ROOT, { text: "ship it", attachments: [file.id] });
    await beginSend("cmd-1", "ship it", [file.id]);
    expect(await storage.drafts.load(ns, ROOT)).toBeNull();
    await storage.operations.settle("cmd-1", { ok: true });
    expect(await storage.drafts.load(ns, ROOT)).toBeNull();
    expect(await storage.attachments.get(file.id)).toMatchObject({ state: "sent" });
    const held = await harness.driver!.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM draft_sends",
    );
    expect(held?.count).toBe(0);
  });

  const rejection = {
    ok: false as const,
    error: {
      class: "input" as const,
      code: "message.too_large",
      message: "The message is larger than 10 MiB.",
      correlation_id: "c-1",
      retry: { kind: "never" as const },
    },
  };

  it("keeps a rejected send beside newer typing, with the reason, until the user acts", async () => {
    const file = await storage.attachments.addDraftFile(ns, PNG, {
      name: "a.png",
      mimeType: "image/png",
    });
    await beginSend("cmd-1", "too big", [file.id]);
    await storage.drafts.save(ns, ROOT, { text: "typed meanwhile", attachments: [] });
    await storage.operations.settle("cmd-1", rejection);
    const draft = await storage.drafts.load(ns, ROOT);
    expect(draft).toMatchObject({
      text: "typed meanwhile",
      recoveries: [
        {
          commandId: "cmd-1",
          text: "too big",
          attachments: [file.id],
          recovery: { kind: "rejected", code: "input/message.too_large" },
        },
      ],
    });
    expect(await storage.attachments.get(file.id)).toMatchObject({ state: "draft" });
    // The composer's live text is newer than what was saved: it is the base.
    const restored = await storage.drafts.restoreRecovery(ns, ROOT, draft!.recoveries[0]!.id, {
      text: "typed meanwhile, and more",
      attachments: [],
    });
    expect(restored.recovered).toEqual({ text: "too big", attachments: [file.id] });
    expect(await storage.drafts.load(ns, ROOT)).toMatchObject({
      text: "too big\n\ntyped meanwhile, and more",
      attachments: [file.id],
      recoveries: [],
    });
    expect(restored.draft).toMatchObject({ text: "too big\n\ntyped meanwhile, and more" });
    expect(await storage.attachments.read(file.id)).toEqual(PNG);
  });

  it("keeps the draft editable when a recovered send and newer typing exceed the bound together", async () => {
    const long = "x".repeat(60);
    await beginSend("cmd-1", long);
    await storage.drafts.save(ns, ROOT, { text: "y".repeat(60), attachments: [] });
    await storage.operations.settle("cmd-1", rejection);
    // Further edits still save, and the sent text is kept whole.
    await storage.drafts.save(ns, ROOT, { text: "y".repeat(61), attachments: [] });
    const draft = await storage.drafts.load(ns, ROOT);
    expect(draft).toMatchObject({ text: "y".repeat(61), recoveries: [{ text: long }] });
    await expect(
      storage.drafts.restoreRecovery(ns, ROOT, draft!.recoveries[0]!.id, {
        text: "y".repeat(61),
        attachments: [],
      }),
    ).rejects.toBeInstanceOf(DraftTooLargeError);
    expect((await storage.drafts.load(ns, ROOT))?.recoveries).toHaveLength(1);
  });

  it("holds a recovered send again for an explicit retry and drops it when that succeeds", async () => {
    const file = await storage.attachments.addDraftFile(ns, PNG, {
      name: "a.png",
      mimeType: "image/png",
    });
    await beginSend("cmd-1", "lost", [file.id]);
    await storage.operations.settle("cmd-1", {
      ok: false,
      error: { ...rejection.error, class: "transport", code: "connection.closed" },
    });
    await storage.operations.applyStatus("cmd-1", { state: "not_received" });
    await storage.drafts.save(ns, ROOT, { text: "newer", attachments: [] });
    expect((await storage.drafts.load(ns, ROOT))?.recoveries).toHaveLength(1);
    await storage.operations.retry("cmd-1", { informed: true });
    expect(await storage.drafts.load(ns, ROOT)).toMatchObject({ text: "newer", recoveries: [] });
    await storage.operations.settle("cmd-1", { ok: true });
    expect(await storage.drafts.load(ns, ROOT)).toMatchObject({ text: "newer", recoveries: [] });
    expect(await storage.attachments.get(file.id)).toMatchObject({ state: "sent" });
  });

  it("keeps the text of a send interrupted by process death until its receipt is known", async () => {
    await beginSend("cmd-1", "lost in flight");
    storage = await harness.reopen(storage);
    expect(await storage.drafts.load(ns, ROOT)).toBeNull();
    expect(await storage.operations.unresolved(ns)).toEqual([
      expect.objectContaining({ commandId: "cmd-1", state: "unresolved", reason: "process_ended" }),
    ]);
    await storage.operations.applyStatus("cmd-1", { state: "not_received" });
    expect(await storage.drafts.load(ns, ROOT)).toMatchObject({
      text: "",
      recoveries: [{ text: "lost in flight", recovery: { kind: "not_received" } }],
    });
  });

  it("drops the text when the receipt shows the send was accepted before the crash", async () => {
    await beginSend("cmd-1", "made it");
    storage = await harness.reopen(storage);
    await storage.operations.applyStatus("cmd-1", { state: "finished", succeeded: true });
    expect(await storage.drafts.load(ns, ROOT)).toBeNull();
    expect(await storage.operations.get("cmd-1")).toMatchObject({
      state: "succeeded",
      resultPruned: true,
    });
  });
});
