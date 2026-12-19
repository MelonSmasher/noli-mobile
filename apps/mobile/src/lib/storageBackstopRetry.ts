/**
 * Runs `protect` now and, when it fails, once more when protected data is readable. A locked launch
 * may refuse new attributes; the retry is registered first, so it runs ahead of storage waiting on
 * the same readiness.
 */
export function protectWithRetry(protect: () => boolean, whenAvailable: () => Promise<void>): void {
  if (protect()) return;
  void whenAvailable().then(protect);
}
