/**
 * Whether the storage gate gave up for this launch (bootStorage's onStuck). The launch root then shows
 * a still screen asking for a relaunch instead of nothing, since the app never loads.
 */
let stuck = false;
/** How many times the gate has reported it stays closed: a screen can tell a new failure apart. */
let failures = 0;
const listeners = new Set<() => void>();

export function markStorageStuck(): void {
  stuck = true;
  failures += 1;
  for (const listener of listeners) listener();
}

export function isStorageStuck(): boolean {
  return stuck;
}

export function storageStuckFailures(): number {
  return failures;
}

export function subscribeStorageStuck(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
