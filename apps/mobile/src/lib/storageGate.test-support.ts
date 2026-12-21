import type { SQLiteDatabase } from "expo-sqlite";

import { storageGate } from "./storageGate";

/**
 * Passes the app's storage gate at once with `database` as the client database, for tests that
 * build the runtime's persistence layer.
 */
export function openStorageGateForTests(database: unknown): Promise<void> {
  return storageGate.start({
    waitForProtectedData: async () => {},
    whenBackstopHolds: async () => {},
    runLegacyWipe: async () => "already-done",
    openStorage: async () => ({
      state: "ready",
      storage: {
        database: database as SQLiteDatabase,
        discarded: null,
        sealedDirectoryUri: "file:///sealed",
      },
    }),
    onRetrySignal: () => ({ remove: () => {} }),
    onStuck: () => {},
    warn: () => {},
  });
}
