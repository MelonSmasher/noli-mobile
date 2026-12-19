// The storage gate (section 9.3 of .noli-port/PORT-PLAN.md). It imports nothing, so anything may
// wait on it, Node tests included; bootStorage.ts gives it its native steps and starts it from
// index.ts, before any storage consumer loads.

/** What the gate runs, in order. */
export interface StorageGateSteps {
  /** Settles the next time protected data is readable (the native unlock event). */
  readonly waitForProtectedData: () => Promise<void>;
  /** The iOS backup backstop's hold (storageBackstop.ts). */
  readonly whenBackstopHolds: () => Promise<void>;
  /** The native 0.1.x wipe. Rejects when its marker cannot be read or a step fails. */
  readonly runLegacyWipe: () => Promise<unknown>;
  /** Calls `listener` on each unlock and each return to the foreground. */
  readonly onRetrySignal: (listener: () => void) => { remove(): void };
  /** A step keeps failing although protected data is readable: the user is asked to relaunch. */
  readonly onStuck: () => void;
  readonly warn: (message: string, cause?: unknown) => void;
}

export interface StorageGate {
  /** See {@link whenLegacyWipeDone}. */
  readonly whenLegacyWipeDone: () => Promise<void>;
  /** See {@link whenStorageReady}. */
  readonly whenStorageReady: () => Promise<void>;
  /** Runs the gate once; later calls return the same run. */
  readonly start: (steps: StorageGateSteps) => Promise<void>;
}

function milestone() {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/**
 * Runs `attempt` until it succeeds: again once protected data is readable, then, after asking the
 * user to relaunch, on each unlock or foreground. A failing step leaves storage closed, not broken.
 */
async function untilDone(attempt: () => Promise<boolean>, steps: StorageGateSteps): Promise<void> {
  if (await attempt()) return;
  await steps.waitForProtectedData();
  if (await attempt()) return;
  steps.onStuck();
  await new Promise<void>((resolve) => {
    let running = false;
    const subscription = steps.onRetrySignal(() => {
      if (running) return;
      running = true;
      void attempt().then((done) => {
        running = false;
        if (!done) return;
        subscription.remove();
        resolve();
      });
    });
  });
}

/**
 * The gate. In order: wait for protected data (a launch while the phone is locked waits here and
 * goes on at the unlock); the backup backstop, then the 0.1.x wipe (section 6.1), which settles
 * `whenLegacyWipeDone`; then `whenStorageReady`. It never fails: a failing step is retried.
 */
export function createStorageGate(): StorageGate {
  const legacyWipe = milestone();
  const storageReady = milestone();
  let started: Promise<void> | undefined;

  async function run(steps: StorageGateSteps): Promise<void> {
    await steps.waitForProtectedData();
    await steps.whenBackstopHolds();
    await untilDone(async () => {
      try {
        await steps.runLegacyWipe();
        return true;
      } catch (cause) {
        // The marker could not be read, or a step failed: never taken as "nothing to wipe".
        steps.warn("[storage] the 0.1.x wipe did not finish", cause);
        return false;
      }
    }, steps);
    legacyWipe.settle();
    storageReady.settle();
  }

  return {
    whenLegacyWipeDone: () => legacyWipe.promise,
    whenStorageReady: () => storageReady.promise,
    start: (steps) => (started ??= run(steps)),
  };
}

/** The app's gate; bootStorage.ts starts it. */
export const storageGate: StorageGate = createStorageGate();

/**
 * Settles once protected data has been readable this launch and the 0.1.x wipe is done, now or
 * by an earlier launch. Never rejects; pending while the gate is closed. Mesh waits on it before
 * the first `noli_mesh_open`, since the wipe removes 0.1.x's Mesh identity. Not the database.
 */
export function whenLegacyWipeDone(): Promise<void> {
  return storageGate.whenLegacyWipeDone();
}

/**
 * Settles once the gate has passed and storage may be opened: the database, the secure store and
 * the files of drafts and outboxes. Every storage consumer waits on it. Never rejects.
 */
export function whenStorageReady(): Promise<void> {
  return storageGate.whenStorageReady();
}
