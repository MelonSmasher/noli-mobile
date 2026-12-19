/**
 * Whether the storage gate gave up for this launch (bootStorage's onStuck). The launch root then shows
 * a still screen asking for a relaunch instead of nothing, since the app never loads.
 */
let stuck = false;
const listeners = new Set<() => void>();

export function markStorageStuck(): void {
  if (stuck) return;
  stuck = true;
  for (const listener of listeners) listener();
}

export function isStorageStuck(): boolean {
  return stuck;
}

export function subscribeStorageStuck(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
