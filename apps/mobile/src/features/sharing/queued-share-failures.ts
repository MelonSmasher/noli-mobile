/**
 * Import attempts on queued shares in this run, by folder. The count backs up the counter file, so
 * a share still parks; a failure's time keeps a second refresh for the same return to Noli (a link
 * and a foreground) from trying the share that just failed and counting it twice.
 */
export function queuedShareFailures(settleMs: number, now: () => number = Date.now) {
  const shares = new Map<string, { readonly count: number; readonly failedMs: number | null }>();
  const count = (folder: string, counted: number) =>
    Math.max(counted, shares.get(folder)?.count ?? 0);
  return {
    /** Attempts so far: the counter file's (`counted`), or this run's where higher. */
    count,
    /**
     * Counts an attempt as the share is taken, before its files are read, so an import that ends
     * the app still counts. Returns the new count; a share that imports is deleted.
     */
    take(folder: string, counted: number): number {
      const next = count(folder, counted) + 1;
      shares.set(folder, { count: next, failedMs: shares.get(folder)?.failedMs ?? null });
      return next;
    },
    /** The attempt failed: automatic reads leave the share alone for `settleMs`. */
    failed(folder: string): void {
      shares.set(folder, { count: shares.get(folder)?.count ?? 0, failedMs: now() });
    },
    settling(folder: string): boolean {
      const failedMs = shares.get(folder)?.failedMs ?? null;
      return failedMs !== null && now() - failedMs < settleMs;
    },
    forget(folder: string): void {
      shares.delete(folder);
    },
  };
}
