/**
 * What a reset of the local data left: storage opening again on its own (`retrying`), a relaunch
 * needed to open it (`relaunch`), nothing erased or not all of it (`failed`), or nothing done
 * because storage opened meanwhile or stays closed for a reason a reset can't fix (`declined`).
 */
export type LocalDataReset = "retrying" | "relaunch" | "failed" | "declined";

/** How an opening attempt ended, as far as a reset is concerned. */
export type OpeningResult = "opened" | "locked" | "vault-unavailable" | "failed";

/** What a reset runs once it is allowed to. */
export interface ResetSteps {
  /**
   * Resolves false, with nothing erased, when the vault refused: its key still loads, or (from API
   * 33) may load later.
   */
  readonly resetCache: () => Promise<boolean>;
  readonly gateStopped: () => boolean;
  readonly retry: () => void;
  readonly warn: (message: string, cause: unknown) => void;
}

/**
 * Keeps a reset and the gate's attempts apart: each waits for the other in flight, so a reset never
 * erases a database that has just opened. A reset runs only after the vault could not use its key
 * (`vault-unavailable`): a lock, a failed migration or open, or the 0.1.x wipe is not the key.
 */
export function createLocalDataReset() {
  let last: OpeningResult | null = null;
  let current: Promise<unknown> | null = null;
  let resetting: Promise<LocalDataReset> | null = null;

  return {
    /** Runs one opening attempt after any reset in progress, and notes how it ended. */
    async opening<T>(run: () => Promise<T>, result: (value: T) => OpeningResult): Promise<T> {
      while (resetting !== null) await resetting;
      const attempt = run();
      current = attempt;
      try {
        const value = await attempt;
        last = result(value);
        return value;
      } catch (cause) {
        last = "failed";
        throw cause;
      } finally {
        if (current === attempt) current = null;
      }
    },

    /** Whether a reset would run now: the last attempt failed on the vault's key. */
    allowed(): boolean {
      return last === "vault-unavailable";
    },

    /**
     * Erases, if still allowed once any attempt in flight has ended; then a gate still running
     * tries again at once, and one that stopped needs a relaunch. A failed erase retries nothing.
     */
    reset(steps: ResetSteps): Promise<LocalDataReset> {
      if (resetting !== null) return resetting;
      const erase = async (): Promise<LocalDataReset> => {
        while (current !== null) await current.catch(() => undefined);
        if (last !== "vault-unavailable") return "declined";
        let erased: boolean;
        try {
          erased = await steps.resetCache();
        } catch (cause) {
          steps.warn("[storage] the local data could not be reset", cause);
          return "failed";
        }
        // Either way the old outcome no longer holds: the next attempt decides again.
        last = null;
        if (!erased) return "declined";
        return steps.gateStopped() ? "relaunch" : "retrying";
      };
      // Cleared before the retry, so the attempt it starts doesn't wait on this reset.
      const done = erase().then(
        (outcome) => {
          resetting = null;
          if (outcome === "retrying") steps.retry();
          return outcome;
        },
        (cause: unknown) => {
          resetting = null;
          throw cause;
        },
      );
      resetting = done;
      return done;
    },
  };
}
