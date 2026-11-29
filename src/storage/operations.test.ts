import { readFileSync } from "node:fs";

import type { UiCommand, UiError } from "@melonsmasher/noli-contracts";

import type { NamespaceHandle } from "./context";
import type { DraftKey } from "./drafts";
import { JournalError } from "./operations";
import type { Storage } from "./storage";
import { server, TestStorage } from "./testing/harness";

const CANARY = "canary-7f3d prompt body that must never reach the journal";

function error(errorClass: UiError["class"], code: string): UiError {
  return {
    class: errorClass,
    code,
    message: `${code} happened`,
    correlation_id: "c",
    retry: { kind: "never" },
  };
}

describe("operation journal", () => {
  let harness: TestStorage;
  let storage: Storage;
  let ns: NamespaceHandle;
  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open({ limits: { resolvedOperations: 2 } });
    ns = await storage.bindServer(server("mac-a", "server-1"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  it("records only the kind and target identifiers, never content", async () => {
    const command: UiCommand = {
      command: "queued.edit",
      thread_id: "t1",
      id: "queued-3",
      expected_revision: 7,
      text: CANARY,
      images: [{ name: "x.png", mime_type: "image/png", data: "Y2FuYXJ5" }],
    };
    const record = await storage.operations.record(ns, "cmd-1", command);
    expect(record).toMatchObject({
      commandId: "cmd-1",
      kind: "queued.edit",
      target: { thread_id: "t1", id: "queued-3" },
      state: "pending",
      attempts: 1,
    });
    await storage.operations.settle("cmd-1", { ok: true });
    await harness.driver!.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const database = readFileSync(harness.databasePath);
    expect(database.includes(Buffer.from("canary-7f3d"))).toBe(false);
    expect(database.includes(Buffer.from("Y2FuYXJ5"))).toBe(false);
    // Negative control: the same check finds text that is stored.
    await storage.drafts.save(
      ns,
      { kind: "new_thread", projectId: null },
      {
        text: "canary-7f3d in a draft",
        attachments: [],
      },
    );
    await harness.driver!.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(harness.databasePath).includes(Buffer.from("canary-7f3d"))).toBe(true);
  });

  it("never journals terminal input", async () => {
    await expect(
      storage.operations.record(ns, "cmd-t", {
        command: "terminal.write",
        terminal_id: "term-1",
        data: [108, 115, 10],
        sequence: 4,
      }),
    ).rejects.toBeInstanceOf(JournalError);
    await expect(
      harness.driver!.run(
        "INSERT INTO operations (command_id, ns, kind, target, state, created_ms, updated_ms) VALUES ('x', ?, 'terminal.write', '{}', 'pending', 0, 0)",
        [ns.id],
      ),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("tells known failures from unknown outcomes", async () => {
    await storage.operations.record(ns, "lost", { command: "threads.archive", thread_id: "t1" });
    await storage.operations.record(ns, "refused", { command: "threads.archive", thread_id: "t2" });
    expect(
      await storage.operations.settle("lost", {
        ok: false,
        error: error("transport", "connection.closed"),
      }),
    ).toMatchObject({ state: "unresolved", reason: "connection_lost" });
    expect(
      await storage.operations.settle("refused", {
        ok: false,
        error: error("conflict", "revision.stale"),
      }),
    ).toMatchObject({ state: "failed", errorCode: "conflict/revision.stale" });
    expect((await storage.operations.unresolved(ns)).map((op) => op.commandId)).toEqual(["lost"]);
  });

  it("survives process death and resolves through receipts, never by resending", async () => {
    const ids = ["running", "done", "pruned", "failed", "never"];
    for (const id of ids) {
      harness.clock += 1;
      await storage.operations.record(ns, id, { command: "threads.settle", thread_id: id });
    }
    storage = await harness.reopen(storage, { limits: { resolvedOperations: 2 } });
    const open = await storage.operations.unresolved(ns);
    expect(open.map((op) => [op.commandId, op.state, op.reason])).toEqual(
      ids.map((id) => [id, "unresolved", "process_ended"]),
    );
    expect(await storage.operations.applyStatus("running", { state: "running" })).toMatchObject({
      state: "pending",
    });
    expect(
      await storage.operations.applyStatus("done", {
        state: "succeeded",
        result: { command: "access.revoke" },
      }),
    ).toMatchObject({ state: "succeeded", resultPruned: false });
    expect(
      await storage.operations.applyStatus("pruned", { state: "finished", succeeded: false }),
    ).toMatchObject({ state: "failed", resultPruned: true });
    expect(
      await storage.operations.applyStatus("failed", {
        state: "failed",
        error: error("workspace", "git.dirty"),
      }),
    ).toMatchObject({ state: "failed", errorCode: "workspace/git.dirty" });
    expect(await storage.operations.applyStatus("never", { state: "not_received" })).toMatchObject({
      state: "not_received",
    });
    expect((await storage.operations.needingAttention()).map((op) => op.commandId)).toEqual([
      "never",
    ]);
  });

  it("retries only on an explicit, informed request and keeps the command id", async () => {
    await storage.operations.record(ns, "cmd-1", { command: "threads.archive", thread_id: "t1" });
    await expect(storage.operations.retry("cmd-1", { informed: true })).rejects.toThrow(/pending/);
    await storage.operations.settle("cmd-1", {
      ok: false,
      error: error("unavailable", "machine.offline"),
    });
    await storage.operations.applyStatus("cmd-1", { state: "not_received" });
    expect(await storage.operations.retry("cmd-1", { informed: true })).toMatchObject({
      commandId: "cmd-1",
      state: "pending",
      attempts: 2,
    });
    await expect(
      storage.operations.record(ns, "cmd-1", { command: "threads.archive", thread_id: "t1" }),
    ).rejects.toThrow(/already journaled/);
  });

  it("keeps uncertainty visible after a server reset and refuses a retry there", async () => {
    await storage.operations.record(ns, "cmd-1", { command: "threads.delete", thread_id: "t1" });
    await storage.bindServer(server("mac-a", "server-2"));
    expect(await storage.operations.needingAttention()).toEqual([
      expect.objectContaining({ commandId: "cmd-1", state: "uncertain", reason: "server_reset" }),
    ]);
    await expect(storage.operations.retry("cmd-1", { informed: true })).rejects.toThrow(/gone/);
    await storage.operations.dismiss("cmd-1");
    expect(await storage.operations.needingAttention()).toEqual([]);
  });

  it("prunes resolved records beyond the bound, never open ones", async () => {
    for (const id of ["a", "b", "c", "d"]) {
      harness.clock += 1;
      await storage.operations.record(ns, id, { command: "threads.mark_read", thread_id: id });
      if (id !== "d") await storage.operations.settle(id, { ok: true });
    }
    await storage.operations.prune();
    const left = await harness.driver!.all<{ command_id: string }>(
      "SELECT command_id FROM operations ORDER BY command_id",
    );
    expect(left.map((row) => row.command_id)).toEqual(["b", "c", "d"]);
  });

  it("keeps the first settlement when a result and a receipt race, never moving it back", async () => {
    // The receipt settles first; the dispatch's own result arrives after.
    await storage.operations.record(ns, "a", { command: "threads.archive", thread_id: "t1" });
    await storage.operations.applyStatus("a", {
      state: "succeeded",
      result: { command: "access.revoke" },
    });
    expect(await storage.operations.settle("a", { ok: true })).toMatchObject({
      state: "succeeded",
    });
    expect(
      await storage.operations.settle("a", { ok: false, error: error("transport", "lost") }),
    ).toMatchObject({ state: "succeeded", reason: null });
    // The dispatch settles first; a late receipt can't downgrade it.
    await storage.operations.record(ns, "b", { command: "threads.archive", thread_id: "t2" });
    await storage.operations.settle("b", { ok: false, error: error("conflict", "revision.stale") });
    const late: Parameters<Storage["operations"]["applyStatus"]>[1][] = [
      { state: "running" },
      { state: "not_received" },
      { state: "succeeded", result: { command: "access.revoke" } },
    ];
    for (const status of late) {
      expect(await storage.operations.applyStatus("b", status)).toMatchObject({
        state: "failed",
        errorCode: "conflict/revision.stale",
      });
    }
    expect(await storage.operations.markUncertain("b", "server_reset")).toMatchObject({
      state: "failed",
    });
    // A late unknown-outcome result keeps a receipt's never-received.
    await storage.operations.record(ns, "c", { command: "threads.archive", thread_id: "t3" });
    await storage.operations.applyStatus("c", { state: "not_received" });
    expect(
      await storage.operations.settle("c", { ok: false, error: error("transport", "lost") }),
    ).toMatchObject({ state: "not_received" });
    // Transitions that aren't settlements still refuse a wrong state.
    await expect(storage.operations.retry("a", { informed: true })).rejects.toBeInstanceOf(
      JournalError,
    );
  });

  describe("operations of deleted drafts", () => {
    const NEW: DraftKey = { kind: "new_thread", projectId: "p1" };
    const ROOT: DraftKey = { kind: "thread", threadId: "t1", bindingId: null, childId: null };
    const create = {
      command: "threads.create",
      project_id: "p1",
      worktree: false,
      settings: { approval: "agent_default", model: "m" },
    } as UiCommand;
    async function owned(id: string, owner: DraftKey, settled = false) {
      await storage.drafts.save(ns, owner, { text: "draft", attachments: [] });
      await storage.operations.record(ns, id, create, { operation: "{}", expected: null, owner });
      if (settled) await storage.operations.settle(id, { ok: true });
    }

    it("stay for their receipts but leave the draft when it's removed", async () => {
      await owned("open", NEW);
      await storage.drafts.remove(ns, NEW);
      expect(await storage.operations.owned(ns, NEW)).toEqual([]);
      expect(await storage.operations.get("open")).toMatchObject({ state: "pending", owner: null });
      // A new draft with the same key starts with nothing in flight.
      await storage.drafts.save(ns, NEW, { text: "another", attachments: [] });
      expect(await storage.operations.owned(ns, NEW)).toEqual([]);
    });

    it("leave their drafts when Clear cache deletes drafts", async () => {
      await owned("open", NEW);
      await owned("done", ROOT, true);
      await storage.clearCache("delete");
      expect(await storage.operations.owned(ns, NEW)).toEqual([]);
      expect(await storage.operations.get("open")).toMatchObject({ state: "pending", owner: null });
      expect(await storage.operations.get("done")).toBeNull();
    });

    it("leave a retained draft when it's discarded", async () => {
      await owned("open", NEW);
      await storage.operations.applyStatus("open", { state: "not_received" });
      // The server was reset: the draft is kept from the retired namespace.
      const old = ns;
      ns = await storage.bindServer(server("mac-a", "server-2"));
      await storage.drafts.discardRetained(old.id, NEW);
      expect(await storage.operations.owned(old, NEW)).toEqual([]);
      expect(await storage.operations.get("open")).toMatchObject({ owner: null });
    });

    it("follow a root draft to its first binding", async () => {
      await owned("open", ROOT);
      await storage.drafts.associateBinding(ns, "t1", "binding-1");
      const bound: DraftKey = { ...ROOT, bindingId: "binding-1" };
      expect(await storage.operations.owned(ns, ROOT)).toEqual([]);
      expect(await storage.operations.owned(ns, bound)).toEqual([
        expect.objectContaining({ commandId: "open", owner: bound }),
      ]);
    });
  });
});
