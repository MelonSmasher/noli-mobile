import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentCatalog } from "./catalog";
import { ownedDataCleanup } from "./environment-owned-data-cleanup";
import { environmentStandings } from "./owned-data-tombstones";
import { readMachinesDocument } from "./mesh/machines-document";
import { MESH_MACHINES_KEY } from "./mesh/store";

/** See `environmentStandings`; the Mesh record is read as stored. */
async function standings() {
  const raw = await runtime.runPromise(
    MobileSecureStorage.MobileSecureStorage.pipe(
      Effect.flatMap((storage) => storage.getItem(MESH_MACHINES_KEY)),
    ),
  );
  return environmentStandings(
    appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.keys(),
    raw ? readMachinesDocument(raw) : null,
  );
}

/**
 * Once the saved catalog has loaded, finishes the cleanups of removed environments that an earlier
 * launch left unfinished (their tombstones). App starts it after the storage gate. When the Mesh
 * record cannot be read whole, nothing is deleted this launch.
 */
export function installOwnedDataCleanupRetry(): () => void {
  let done = false;
  let unsubscribe: (() => void) | undefined;
  const run = () => {
    if (done || !appAtomRegistry.get(environmentCatalog.catalogValueAtom).isReady) return;
    done = true;
    unsubscribe?.();
    void standings()
      .then((standing) => (standing ? ownedDataCleanup.retryLeftovers(standing) : undefined))
      .catch((cause: unknown) =>
        console.warn("[storage] could not finish earlier cleanups", cause),
      );
  };
  unsubscribe = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, run);
  run();
  return () => {
    done = true;
    unsubscribe?.();
  };
}
