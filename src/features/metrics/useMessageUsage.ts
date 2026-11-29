import type { LiveUsage, MessageUsage } from "@melonsmasher/noli-contracts";
import { useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import { AppDataContext, useGateway, type AppData } from "../../data";
import { readerFor } from "./hooks";
import { changedThreads, MessageUsageBatcher } from "./message-usage";

const batchers = new WeakMap<AppData, Map<string, MessageUsageBatcher>>();

function batcherFor(data: AppData, machineId: string): MessageUsageBatcher {
  let machines = batchers.get(data);
  if (!machines) batchers.set(data, (machines = new Map()));
  let batcher = machines.get(machineId);
  if (!batcher) {
    const read = readerFor(data);
    batcher = new MessageUsageBatcher({
      read: (threadId, responseIds) =>
        read(machineId, { op: "usage.messages", thread_id: threadId, response_ids: responseIds }),
      setTimer: (run, ms) => setTimeout(run, ms),
    });
    machines.set(machineId, batcher);
  }
  return batcher;
}

/**
 * One assistant message's usage (`usage.messages`, batched by response id,
 * one request in flight per machine): a row, `null` when the ledger has none,
 * or undefined while unknown. Format with `messageCostLabel`. Rows refetch
 * when the thread's live totals change while some screen holds the Gateway
 * stream; this hook never opens it.
 */
export function useMessageUsage(
  machineId: string,
  threadId: string,
  responseId: string | null,
): MessageUsage | null | undefined {
  const data = useContext(AppDataContext);
  const batcher = useMemo(() => (data ? batcherFor(data, machineId) : null), [data, machineId]);
  const live = useGateway(machineId, { enabled: false }).live;
  useEffect(() => {
    if (!batcher || !responseId) return;
    return batcher.track(threadId, responseId);
  }, [batcher, threadId, responseId]);
  useEffect(() => {
    if (!batcher || !live) return;
    const previous = lastLive.get(batcher) ?? null;
    if (previous === live) return;
    lastLive.set(batcher, live);
    batcher.liveChanged(changedThreads(previous, live));
  }, [batcher, live]);
  const subscribe = useCallback(
    (onChange: () => void) => batcher?.subscribe(onChange) ?? (() => undefined),
    [batcher],
  );
  return useSyncExternalStore(subscribe, () =>
    batcher && responseId ? batcher.get(threadId, responseId) : undefined,
  );
}

const lastLive = new WeakMap<MessageUsageBatcher, LiveUsage>();
