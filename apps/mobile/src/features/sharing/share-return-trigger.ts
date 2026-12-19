/**
 * Refreshes for a return to Noli once, though it can bring both a foreground and a share link in
 * either order: a call within `settleMs` of the last refresh (or of the start, which refreshed on
 * its own) is the same return.
 */
export function shareReturnTrigger(
  refresh: () => void,
  settleMs: number,
  now: () => number = Date.now,
): () => void {
  let refreshedMs = now();
  return () => {
    const at = now();
    if (at - refreshedMs < settleMs) return;
    refreshedMs = at;
    refresh();
  };
}
