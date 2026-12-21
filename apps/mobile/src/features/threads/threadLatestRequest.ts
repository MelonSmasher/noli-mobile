import type { EnvironmentId, ThreadId } from "@noli/contracts";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";

// A link to a thread lands it at its newest activity (#11). A thread that opens anew does by
// itself; the one already on screen keeps its feed, as its screen is keyed by thread, so it takes
// the request and scrolls there. Opening a thread any other way keeps the reader's place.
// Only the latest request is kept: a screen acts on it once, when it names its thread.
let latest: { readonly threadKey: string; readonly sequence: number } = {
  threadKey: "",
  sequence: 0,
};
const listeners = new Set<() => void>();

/** Asks the thread `threadKey` (scopedThreadKey) to show its newest activity. */
export function requestThreadLatest(threadKey: string): void {
  latest = { threadKey, sequence: latest.sequence + 1 };
  for (const listener of listeners) listener();
}

/** The thread a link selects, by its scoped key: a thread link that names one, or nothing. */
export function linkedThreadKey(detail: {
  readonly name: string;
  readonly params?: { readonly environmentId?: unknown; readonly threadId?: unknown } | undefined;
}): string | null {
  const { environmentId, threadId } = detail.params ?? {};
  // As the thread route reads them: a non-empty string each.
  const named = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
  return detail.name === "Thread" && named(environmentId) && named(threadId)
    ? scopedThreadKey(environmentId as EnvironmentId, threadId as ThreadId)
    : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calls `onRequest` when a request names `threadKey` while the caller is mounted: not for one made
 * before, which opened the thread at its end already.
 */
export function useThreadLatestRequest(threadKey: string, onRequest: () => void): void {
  const request = useSyncExternalStore(subscribe, () => latest);
  const seen = useRef(request.sequence);
  const handle = useEffectEvent(onRequest);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- runs the screen's scroll to its newest activity when a link asks for it
  useEffect(() => {
    if (request.sequence === seen.current) return;
    seen.current = request.sequence;
    if (request.threadKey === threadKey) handle();
  }, [request, threadKey]);
}
