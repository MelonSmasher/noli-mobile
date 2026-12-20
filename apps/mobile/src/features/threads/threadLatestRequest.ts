import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

// A link to a thread lands it at its newest activity (#11). A thread that opens anew does by
// itself; the one already on screen keeps its feed, as its screen is keyed by thread, so it takes
// the request and scrolls there. Opening a thread any other way keeps the reader's place.
const requests = new Map<string, number>();
const listeners = new Set<() => void>();

/** Asks the thread `threadKey` (scopedThreadKey) to show its newest activity. */
export function requestThreadLatest(threadKey: string): void {
  requests.set(threadKey, (requests.get(threadKey) ?? 0) + 1);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calls `onRequest` for each request made for `threadKey` while the caller is mounted: not for
 * one made before, which opened the thread at its end already.
 */
export function useThreadLatestRequest(threadKey: string, onRequest: () => void): void {
  const count = useSyncExternalStore(subscribe, () => requests.get(threadKey) ?? 0);
  const seen = useRef(count);
  const handle = useEffectEvent(onRequest);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- runs the screen's scroll to its newest activity when a link asks for it
  useEffect(() => {
    if (count === seen.current) return;
    seen.current = count;
    handle();
  }, [count]);
}
