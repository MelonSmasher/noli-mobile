import type { LiveUsage, MessageUsage } from "@melonsmasher/noli-contracts";

import { changedThreads, MessageUsageBatcher } from "./message-usage";
import { totals } from "./__fixtures__/usage";

const usage = (response_id: string, requests = 1): MessageUsage => ({
  response_id,
  model_label: "Opus",
  totals: totals(requests),
});

function harness() {
  const reads: { threadId: string; ids: string[]; resolve(rows: MessageUsage[] | Error): void }[] =
    [];
  let timer: (() => void) | null = null;
  const batcher = new MessageUsageBatcher({
    read: (threadId, ids) => {
      const { promise, resolve, reject } = Promise.withResolvers<MessageUsage[]>();
      reads.push({
        threadId,
        ids,
        resolve: (rows) => (rows instanceof Error ? reject(rows) : resolve(rows)),
      });
      return promise;
    },
    setTimer: (run) => {
      timer = run;
    },
  });
  const flush = async () => {
    const run = timer;
    timer = null;
    run?.();
    await Promise.resolve();
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { batcher, reads, flush, settle };
}

it("batches a thread's mounted rows into one read and caches the answer", async () => {
  const { batcher, reads, flush, settle } = harness();
  batcher.track("t1", "r1");
  batcher.track("t1", "r2");
  await flush();
  expect(reads.map((read) => [read.threadId, read.ids])).toEqual([["t1", ["r1", "r2"]]]);
  reads[0]!.resolve([usage("r1")]);
  await settle();
  expect(batcher.get("t1", "r1")?.response_id).toBe("r1");
  // The ledger had no row for r2: recorded as null, not refetched on re-render.
  expect(batcher.get("t1", "r2")).toBeNull();
});

it("keeps one request in flight per machine", async () => {
  const { batcher, reads, flush, settle } = harness();
  batcher.track("t1", "r1");
  await flush();
  batcher.track("t2", "r9");
  await flush();
  expect(reads).toHaveLength(1);
  reads[0]!.resolve([usage("r1")]);
  await settle();
  expect(reads.map((read) => read.threadId)).toEqual(["t1", "t2"]);
});

it("refetches only mounted rows when the thread's live totals change, keeping values meanwhile", async () => {
  const { batcher, reads, flush, settle } = harness();
  const release = batcher.track("t1", "r1");
  await flush();
  reads[0]!.resolve([usage("r1", 1)]);
  await settle();
  batcher.liveChanged(["t1", "t-other"]);
  await flush();
  expect(reads).toHaveLength(2);
  expect(batcher.get("t1", "r1")?.totals.requests).toBe(1);
  reads[1]!.resolve([usage("r1", 2)]);
  await settle();
  expect(batcher.get("t1", "r1")?.totals.requests).toBe(2);
  release();
  await settle();
  expect(batcher.get("t1", "r1")).toBeUndefined();
});

it("a failed read keeps the last known row", async () => {
  const { batcher, reads, flush, settle } = harness();
  batcher.track("t1", "r1");
  await flush();
  reads[0]!.resolve([usage("r1")]);
  await settle();
  batcher.liveChanged(["t1"]);
  await flush();
  reads[1]!.resolve(new Error("offline"));
  await settle();
  expect(batcher.get("t1", "r1")?.response_id).toBe("r1");
});

it("detects changed and departed threads between live snapshots", () => {
  const before: LiveUsage = {
    updated_ms: 1,
    threads: [
      { thread_id: "a", totals: totals(1) },
      { thread_id: "b", totals: totals(1) },
    ],
  };
  const after: LiveUsage = {
    updated_ms: 2,
    threads: [
      { thread_id: "a", totals: totals(1) },
      { thread_id: "c", totals: totals(2) },
    ],
  };
  expect(changedThreads(before, after)).toEqual(["c", "b"]);
  expect(changedThreads(null, after)).toEqual(["a", "c"]);
});
