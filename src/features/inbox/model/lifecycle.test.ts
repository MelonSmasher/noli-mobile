import type { UiCommand } from "@melonsmasher/noli-contracts";

import { ClientError } from "../../../../modules/noli-runtime";
import { machine, NOW, SERVER, thread } from "../__fixtures__/threads";
import { buildInbox, NO_FILTERS } from "./inbox";
import {
  lifecycleCommand,
  runLifecycle,
  type LifecycleAction,
  type Mutate,
  type MutationOutcomeLike,
} from "./lifecycle";
import { InboxOverlays } from "./overlays";
import { ThreadOrder } from "./thread-order";

/** Machine "m" as the fixtures' server answers for it. */
const M = { machineId: "m", serverId: SERVER };

function harness(reply: (command: UiCommand) => Promise<MutationOutcomeLike>) {
  const overlays = new InboxOverlays();
  const calls: { machineId: string; command: UiCommand; expected: number | null | undefined }[] =
    [];
  const mutate: Mutate = (machineId, command, opts) => {
    calls.push({ machineId, command, expected: opts?.expected });
    return reply(command);
  };
  const view = (threads = [thread("t1")]) =>
    buildInbox([machine("m", threads)], overlays, new ThreadOrder(), NO_FILTERS, NOW);
  return { overlays, calls, view, deps: { mutate, overlays, now: () => NOW } };
}

describe("lifecycle commands", () => {
  it.each<[LifecycleAction, UiCommand]>([
    [
      { kind: "rename", title: "  New title " },
      { command: "threads.rename", thread_id: "t1", title: "New title" },
    ],
    [
      { kind: "snooze", untilMs: 5 },
      { command: "threads.snooze", thread_id: "t1", until_ms: 5 },
    ],
    [{ kind: "unsnooze" }, { command: "threads.unsnooze", thread_id: "t1" }],
    [{ kind: "settle" }, { command: "threads.settle", thread_id: "t1" }],
    [{ kind: "unsettle" }, { command: "threads.unsettle", thread_id: "t1" }],
    [{ kind: "archive" }, { command: "threads.archive", thread_id: "t1" }],
    [{ kind: "unarchive" }, { command: "threads.unarchive", thread_id: "t1" }],
    [{ kind: "delete" }, { command: "threads.delete", thread_id: "t1" }],
    [{ kind: "markRead" }, { command: "threads.mark_read", thread_id: "t1" }],
    [{ kind: "resolveAttention" }, { command: "threads.resolve_attention", thread_id: "t1" }],
    [
      { kind: "approveOpen", requestId: "r1" },
      { command: "threads.approve_open", thread_id: "t1", request_id: "r1" },
    ],
    [
      { kind: "dismissOpen", requestId: "r1" },
      { command: "threads.dismiss_open", thread_id: "t1", request_id: "r1" },
    ],
    [
      { kind: "cancelFinish", requestId: "r1" },
      { command: "threads.cancel_finish", thread_id: "t1", request_id: "r1" },
    ],
  ])("%j sends %j", (action, command) => {
    expect(lifecycleCommand("t1", action)).toEqual(command);
  });
});

describe("runLifecycle", () => {
  it("leaves the shelf at once and settles on the server's row", async () => {
    const reply = Promise.withResolvers<MutationOutcomeLike>();
    const { deps, view } = harness(() => reply.promise);
    const settled = thread("t1", {
      revision: 11,
      settlement: {
        settled: true,
        kept_active: false,
        auto_settle_disabled: false,
        reason: "manual",
      },
    });
    const running = runLifecycle(deps, M, thread("t1"), { kind: "settle" });
    expect(view().settled.map((row) => [row.thread.id, row.pending])).toEqual([["t1", true]]);
    reply.resolve({ state: "succeeded", result: { command: "threads.settle", result: settled } });
    await expect(running).resolves.toEqual({ state: "ok", thread: settled });
    // The stream still has the old row: the reply's newer row is shown.
    expect(view().settled.map((row) => [row.thread.revision, row.pending])).toEqual([[11, false]]);
  });

  it("guards a rename with the row's revision and nothing else by default", async () => {
    const { deps, calls } = harness(async () => ({
      state: "succeeded",
      result: { command: "threads.rename", result: thread("t1", { title: "x" }) },
    }));
    await runLifecycle(deps, M, thread("t1", { revision: 7 }), { kind: "rename", title: "x" });
    await runLifecycle(deps, M, thread("t1", { revision: 7 }), { kind: "archive" });
    expect(calls.map((call) => call.expected)).toEqual([7, null]);
  });

  it("carries a bulk batch's frozen revision", async () => {
    const { deps, calls } = harness(async () => ({
      state: "succeeded",
      result: { command: "threads.delete" },
    }));
    await runLifecycle(deps, M, thread("t1", { revision: 9 }), { kind: "delete" }, 4);
    expect(calls[0]!.expected).toBe(4);
  });

  it("reports a stale target and restores the row", async () => {
    const error = { class: "conflict", code: "revision.stale", message: "changed" };
    const { deps, view } = harness(async () => ({ state: "failed", error }));
    const result = await runLifecycle(deps, M, thread("t1"), { kind: "archive" });
    expect(result).toEqual({ state: "stale", error });
    expect(view().active.map((row) => [row.thread.id, row.pending])).toEqual([["t1", false]]);
  });

  it("reports a refusal (e.g. archived on desktop meanwhile) and restores the row", async () => {
    const error = { class: "invalid", code: "thread.archived", message: "Thread is archived" };
    const { deps, view } = harness(async () => ({ state: "failed", error }));
    await expect(
      runLifecycle(deps, M, thread("t1"), { kind: "snooze", untilMs: NOW + 1 }),
    ).resolves.toEqual({
      state: "failed",
      error,
    });
    expect(view().snoozed).toEqual([]);
    expect(view().active).toHaveLength(1);
  });

  it("never claims success for an unresolved command", async () => {
    const { deps, view } = harness(async () => ({ state: "unresolved", commandId: "c1" }));
    await expect(runLifecycle(deps, M, thread("t1"), { kind: "settle" })).resolves.toEqual({
      state: "unresolved",
      commandId: "c1",
    });
    expect(view().settled).toEqual([]);
  });

  it("reports an offline machine without leaving anything pending", async () => {
    const offline = {
      class: "unavailable" as const,
      code: "machine.offline",
      message: "m is offline.",
    };
    const { deps, view } = harness(() =>
      Promise.reject(new ClientError(offline, JSON.stringify(offline))),
    );
    await expect(runLifecycle(deps, M, thread("t1"), { kind: "archive" })).resolves.toEqual({
      state: "offline",
    });
    expect(view().active.map((row) => row.pending)).toEqual([false]);
  });

  it("hides a deleted row until the stream drops it", async () => {
    const { deps, view } = harness(async () => ({
      state: "succeeded",
      result: { command: "threads.delete" },
    }));
    await expect(runLifecycle(deps, M, thread("t1"), { kind: "delete" })).resolves.toEqual({
      state: "ok",
      thread: null,
    });
    expect(view().active).toEqual([]);
  });

  it("returns the thread an approved proposal created and lists it", async () => {
    const source = thread("t1", { revision: 12, pending_thread_open: null });
    const created = thread("t-new", { title: "Proposed", revision: 13 });
    const { deps, view } = harness(async () => ({
      state: "succeeded",
      result: { command: "threads.approve_open", result: { source, created } },
    }));
    const proposing = thread("t1", {
      pending_thread_open: {
        request_id: "r1",
        title: "Proposed",
        problem: "Split this out",
        requested_ms: NOW,
        binding_id: "b",
        generation: 1,
        session_id: "s",
      },
    });
    await expect(
      runLifecycle(deps, M, proposing, { kind: "approveOpen", requestId: "r1" }),
    ).resolves.toEqual({
      state: "ok",
      thread: source,
      created,
    });
    expect(
      view([proposing])
        .active.map((row) => row.thread.id)
        .sort(),
    ).toEqual(["t-new", "t1"]);
    expect(
      view([proposing]).active.find((row) => row.thread.id === "t1")!.thread.pending_thread_open,
    ).toBeNull();
  });

  it("adds an unarchived thread from its reply", async () => {
    const restored = thread("t9", { revision: 30 });
    const { deps, view } = harness(async () => ({
      state: "succeeded",
      result: { command: "threads.unarchive", result: restored },
    }));
    await runLifecycle(deps, M, thread("t9", { state: "archived" }), { kind: "unarchive" });
    expect(view([]).active.map((row) => row.thread.id)).toEqual(["t9"]);
  });

  it("takes a pruned result as done: a delete stays hidden, other rows come from the stream", async () => {
    const pruned = harness(async () => ({ state: "succeeded", result: null }));
    await expect(runLifecycle(pruned.deps, M, thread("t1"), { kind: "delete" })).resolves.toEqual({
      state: "ok",
      thread: null,
    });
    expect(pruned.view().active).toEqual([]);
    const settle = harness(async () => ({ state: "succeeded", result: null }));
    await runLifecycle(settle.deps, M, thread("t1"), { kind: "settle" });
    expect(settle.view().active.map((row) => [row.thread.id, row.pending])).toEqual([
      ["t1", false],
    ]);
  });

  it("treats an unexpected reply as a failure, not success", async () => {
    const { deps } = harness(async () => ({
      state: "succeeded",
      result: { command: "projects.cancel_clone" },
    }));
    const result = await runLifecycle(deps, M, thread("t1"), { kind: "settle" });
    expect(result.state).toBe("failed");
  });
});
