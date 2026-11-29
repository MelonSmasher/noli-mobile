import type { ThreadSummary } from "@melonsmasher/noli-contracts";

import { machine, NOW, thread } from "../__fixtures__/threads";
import { bulkSummary, freezeBulk, runBulk, type BulkTarget } from "./bulk";
import { buildInbox, NO_FILTERS } from "./inbox";
import type { LifecycleResult } from "./lifecycle";
import { InboxOverlays } from "./overlays";
import { ThreadOrder } from "./thread-order";

const settled = { settled: true, kept_active: false, auto_settle_disabled: false };

function settledRows(filters = NO_FILTERS) {
  return buildInbox(
    [
      machine("m-a", [
        thread("s1", { settlement: settled, title: "Merged pairing" }),
        thread("s2", { settlement: settled, title: "Docs" }),
        thread("active", { title: "Merged but active" }),
      ]),
      machine("m-b", [thread("s3", { settlement: settled, title: "Merged inbox" })], {
        online: false,
      }),
    ],
    new InboxOverlays(),
    new ThreadOrder(),
    filters,
    NOW,
  ).settled;
}

describe("freezeBulk", () => {
  it("takes only the settled rows matching the current search", () => {
    const targets = freezeBulk(settledRows({ ...NO_FILTERS, search: "merged" }), NOW);
    expect(targets.map((target) => `${target.machineId}/${target.threadId}`).sort()).toEqual([
      "m-a/s1",
      "m-b/s3",
    ]);
  });
});

describe("runBulk", () => {
  const current =
    (threads: Record<string, { online: boolean; thread: ThreadSummary | null }>) =>
    (target: BulkTarget) =>
      threads[target.key] ?? { online: false, thread: null };

  it("skips offline, changed and unsettled threads and counts every outcome", async () => {
    const targets = freezeBulk(settledRows(), NOW);
    const byKey = Object.fromEntries(targets.map((target) => [target.threadId, target.key]));
    const results: Record<string, LifecycleResult> = {
      s1: { state: "ok", thread: null },
      s2: { state: "failed", error: { class: "internal", code: "x", message: "boom" } },
    };
    const ran: string[] = [];
    const result = await runBulk(targets, "delete", {
      current: current({
        [byKey.s1!]: { online: true, thread: thread("s1", { settlement: settled }) },
        [byKey.s2!]: { online: true, thread: thread("s2", { settlement: settled }) },
        [byKey.s3!]: { online: false, thread: thread("s3", { settlement: settled }) },
      }),
      run: async (target) => {
        ran.push(target.threadId);
        return results[target.threadId]!;
      },
      now: () => NOW,
    });
    expect(ran.sort()).toEqual(["s1", "s2"]);
    expect(result).toEqual({ action: "delete", succeeded: 1, skipped: 1, failed: 1 });
    expect(bulkSummary(result)).toBe(
      "Deleted 1 thread · 1 skipped (offline or changed) · 1 failed.",
    );
  });

  it("skips a thread whose revision moved or that was unsettled after the sheet opened", async () => {
    const targets = freezeBulk(settledRows(), NOW).filter((target) => target.machineId === "m-a");
    const [first, second] = targets;
    const run = jest.fn(async (): Promise<LifecycleResult> => ({ state: "ok", thread: null }));
    const result = await runBulk(targets, "archive", {
      current: current({
        [first!.key]: {
          online: true,
          thread: thread(first!.threadId, { settlement: settled, revision: 11 }),
        },
        [second!.key]: { online: true, thread: thread(second!.threadId) },
      }),
      run,
      now: () => NOW,
    });
    expect(run).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "archive", succeeded: 0, skipped: 2, failed: 0 });
  });

  it("counts a stale reply as skipped and keeps going after a throw", async () => {
    const targets: BulkTarget[] = ["a", "b", "c"].map((id) => ({
      key: id,
      machineId: "m",
      serverId: "srv-1",
      threadId: id,
      revision: 10,
    }));
    const result = await runBulk(targets, "archive", {
      current: (target) => ({
        online: true,
        thread: thread(target.threadId, { settlement: settled }),
      }),
      run: async (target) => {
        if (target.threadId === "a") throw new Error("lost");
        if (target.threadId === "b") {
          return {
            state: "stale",
            error: { class: "conflict", code: "revision.stale", message: "" },
          };
        }
        return { state: "ok", thread: null };
      },
      now: () => NOW,
    });
    expect(result).toEqual({ action: "archive", succeeded: 1, skipped: 1, failed: 1 });
  });

  it("runs at most four commands at once", async () => {
    const targets: BulkTarget[] = Array.from({ length: 10 }, (_, i) => ({
      key: `k${i}`,
      machineId: "m",
      serverId: "srv-1",
      threadId: `t${i}`,
      revision: 10,
    }));
    const held: (() => void)[] = [];
    const progress: number[] = [];
    const running = runBulk(targets, "archive", {
      current: (target) => ({
        online: true,
        thread: thread(target.threadId, { settlement: settled }),
      }),
      run: async () => {
        const gate = Promise.withResolvers<void>();
        held.push(gate.resolve);
        await gate.promise;
        return { state: "ok", thread: null };
      },
      now: () => NOW,
      onProgress: (done) => progress.push(done),
    });
    const peaks: number[] = [];
    while (progress.length < targets.length) {
      await Promise.resolve();
      await Promise.resolve();
      peaks.push(held.length);
      held.splice(0).forEach((release) => release());
    }
    const result = await running;
    expect(Math.max(...peaks)).toBe(4);
    expect(result.succeeded).toBe(10);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});
