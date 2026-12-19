import { environmentCatalog } from "./catalog";
import { ownedDataCleanup } from "./environment-owned-data-cleanup";
import { appAtomRegistry } from "../state/atom-registry";

/**
 * Once the saved catalog has loaded, finishes the cleanups of removed environments that an earlier
 * launch left unfinished (their tombstones). App starts it after the storage gate.
 */
export function installOwnedDataCleanupRetry(): () => void {
  let done = false;
  const run = () => {
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    if (done || !catalog.isReady) return;
    done = true;
    unsubscribe?.();
    void ownedDataCleanup
      .retryLeftovers((environmentId) => catalog.entries.has(environmentId))
      .catch((cause: unknown) => console.warn("[storage] could not finish earlier cleanups", cause));
  };
  let unsubscribe: (() => void) | undefined;
  unsubscribe = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, run);
  run();
  return () => {
    done = true;
    unsubscribe?.();
  };
}
