// The storage gate (section 9.3 of .noli-port/PORT-PLAN.md). It has no runtime imports, so anything
// may wait on it, Node tests included; bootStorage.ts gives it its native steps and starts it from
// index.ts, before any storage consumer loads.
import type { SQLiteDatabase } from "expo-sqlite";

import type { CacheDiscard } from "../../modules/noli-vault";

/** What opening storage came to: the opened storage, or why it stays closed for now. */
export type StorageOpening<Opened> =
  | { readonly state: "ready"; readonly storage: Opened }
  /** The key cannot be read until the device is unlocked. */
  | { readonly state: "locked" }
  /** The keystore failed, or the build has no SQLCipher. */
  | { readonly state: "unavailable" };

/** What the gate runs, in order. */
export interface StorageGateSteps<Opened> {
  /** Settles the next time protected data is readable (the native unlock event). */
  readonly waitForProtectedData: () => Promise<void>;
  /** The iOS backup backstop's hold (storageBackstop.ts). */
  readonly whenBackstopHolds: () => Promise<void>;
  /** The native 0.1.x wipe. Rejects when its marker cannot be read or a step fails. */
  readonly runLegacyWipe: () => Promise<unknown>;
  /** The vault's `prepareCache`, then the database's open. Rejects when the open fails. */
  readonly openStorage: () => Promise<StorageOpening<Opened>>;
  /** Calls `listener` on each unlock and each return to the foreground. */
  readonly onRetrySignal: (listener: () => void) => { remove(): void };
  /** A step keeps failing although protected data is readable: the user is asked to relaunch. */
  readonly onStuck: () => void;
  readonly warn: (message: string, cause?: unknown) => void;
}

export interface StorageGate<Opened> {
  /** See {@link whenLegacyWipeDone}. */
  readonly whenLegacyWipeDone: () => Promise<void>;
  /** See {@link whenStorageReady}. */
  readonly whenStorageReady: () => Promise<void>;
  /** The storage the gate opened; settles with `whenStorageReady`. */
  readonly whenStorageOpened: () => Promise<Opened>;
  /** The storage the gate opened, or undefined before it has. */
  readonly openedStorage: () => Opened | undefined;
  /** Runs the gate once; later calls return the same run. */
  readonly start: (steps: StorageGateSteps<Opened>) => Promise<void>;
}

function milestone<A>() {
  let settle!: (value: A) => void;
  const promise = new Promise<A>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

type Attempt = "done" | "locked" | "failed";

/**
 * Runs `attempt` until it is done: again once protected data is readable, then on each unlock or
 * foreground. A failure (not a lock) asks the user to relaunch. Storage stays closed, not broken.
 */
async function untilDone(
  attempt: () => Promise<Attempt>,
  steps: StorageGateSteps<unknown>,
): Promise<void> {
  if ((await attempt()) === "done") return;
  await steps.waitForProtectedData();
  await new Promise<void>((resolve) => {
    // Listening starts before the next attempt, and a signal during an attempt runs one more after
    // it, so an unlock is never missed.
    let running = false;
    let again = false;
    const run = () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      void attempt().then((result) => {
        running = false;
        if (result === "done") {
          subscription.remove();
          resolve();
          return;
        }
        if (result === "failed") steps.onStuck();
        if (again) {
          again = false;
          run();
        }
      });
    };
    const subscription = steps.onRetrySignal(run);
    run();
  });
}

/**
 * The gate. In order: wait for protected data (a launch while the phone is locked waits here and
 * goes on at the unlock); the backup backstop; the 0.1.x wipe (section 6.1), which settles
 * `whenLegacyWipeDone`; the vault's `prepareCache` and the database's open, waiting through a
 * locked keystore; then `whenStorageReady`. It never fails: a failing step is retried.
 */
export function createStorageGate<Opened>(): StorageGate<Opened> {
  const legacyWipe = milestone<void>();
  const storageOpened = milestone<Opened>();
  const storageReady = milestone<void>();
  let started: Promise<void> | undefined;
  let openedStorage: Opened | undefined;

  async function run(steps: StorageGateSteps<Opened>): Promise<void> {
    await steps.waitForProtectedData();
    await steps.whenBackstopHolds();
    await untilDone(async () => {
      try {
        await steps.runLegacyWipe();
        return "done";
      } catch (cause) {
        // The marker could not be read, or a step failed: never taken as "nothing to wipe".
        steps.warn("[storage] the 0.1.x wipe did not finish", cause);
        return "failed";
      }
    }, steps);
    legacyWipe.settle();
    let opened: { readonly storage: Opened } | undefined;
    await untilDone(async () => {
      try {
        const opening = await steps.openStorage();
        if (opening.state === "ready") opened = opening;
        else if (opening.state === "unavailable") steps.warn("[storage] the vault is unavailable");
        return opening.state === "ready"
          ? "done"
          : opening.state === "locked"
            ? "locked"
            : "failed";
      } catch (cause) {
        steps.warn("[storage] the database did not open", cause);
        return "failed";
      }
    }, steps);
    openedStorage = opened!.storage;
    storageOpened.settle(openedStorage);
    storageReady.settle();
  }

  return {
    whenLegacyWipeDone: () => legacyWipe.promise,
    whenStorageReady: () => storageReady.promise,
    whenStorageOpened: () => storageOpened.promise,
    openedStorage: () => openedStorage,
    start: (steps) => (started ??= run(steps)),
  };
}

/** What the app's gate opens: the SQLCipher database, and why an unreadable one was replaced. */
export interface OpenedStorage {
  readonly database: SQLiteDatabase;
  /** The vault's sealed files (composer attachments), as a file URL. */
  readonly sealedDirectoryUri: string;
  readonly discarded: CacheDiscard | null;
}

/** The app's gate; bootStorage.ts starts it. */
export const storageGate: StorageGate<OpenedStorage> = createStorageGate<OpenedStorage>();

/**
 * Settles once protected data has been readable this launch and the 0.1.x wipe is done, now or
 * by an earlier launch. Never rejects; pending while the gate is closed. Mesh waits on it before
 * the first `noli_mesh_open`, since the wipe removes 0.1.x's Mesh identity. Not the database.
 */
export function whenLegacyWipeDone(): Promise<void> {
  return storageGate.whenLegacyWipeDone();
}

/**
 * Settles once the gate has passed and storage is open: the database, the secure store and the
 * files of drafts and outboxes may be used. Every storage consumer waits on it. Never rejects.
 */
export function whenStorageReady(): Promise<void> {
  return storageGate.whenStorageReady();
}
