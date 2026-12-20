/**
 * What a reset of the local data left: storage opening again on its own (`retrying`), a relaunch
 * needed to open it (`relaunch`), or nothing erased or not all of it (`failed`).
 */
export type LocalDataReset = "retrying" | "relaunch" | "failed";

/**
 * The reset's order: erase first; only once that succeeded, a gate still running tries again at
 * once, and a gate that stopped needs a relaunch. A failed erase retries nothing.
 */
export async function resetThenRetry(steps: {
  readonly resetCache: () => Promise<void>;
  readonly gateStopped: () => boolean;
  readonly retry: () => void;
  readonly warn: (message: string, cause: unknown) => void;
}): Promise<LocalDataReset> {
  try {
    await steps.resetCache();
  } catch (cause) {
    steps.warn("[storage] the local data could not be reset", cause);
    return "failed";
  }
  if (steps.gateStopped()) return "relaunch";
  steps.retry();
  return "retrying";
}
