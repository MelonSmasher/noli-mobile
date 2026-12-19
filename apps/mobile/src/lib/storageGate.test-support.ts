import { storageGate } from "./storageGate";

/** Passes the app's storage gate at once, for tests that build the runtime's persistence layer. */
export function openStorageGateForTests(): Promise<void> {
  return storageGate.start({
    waitForProtectedData: async () => {},
    whenBackstopHolds: async () => {},
    runLegacyWipe: async () => "already-done",
    onRetrySignal: () => ({ remove: () => {} }),
    onStuck: () => {},
    warn: () => {},
  });
}
