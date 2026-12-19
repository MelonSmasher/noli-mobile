import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentCatalog } from "./catalog";
import { ownedDataCleanup } from "./environment-owned-data-cleanup";
import { registeredEnvironmentIds } from "./owned-data-tombstones";
import { readMachinesDocument } from "./mesh/machines-document";
import { MESH_MACHINES_KEY } from "./mesh/store";

/** See `registeredEnvironmentIds`; the Mesh record is read as stored. */
async function registeredEnvironments(): Promise<ReadonlySet<string>> {
  const raw = await runtime.runPromise(
    MobileSecureStorage.MobileSecureStorage.pipe(
      Effect.flatMap((storage) => storage.getItem(MESH_MACHINES_KEY)),
    ),
  );
  return registeredEnvironmentIds(
    appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.keys(),
    raw ? readMachinesDocument(raw).document : undefined,
  );
}

/**
 * Once the saved catalog has loaded, finishes the cleanups of removed environments that an earlier
 * launch left unfinished (their tombstones). App starts it after the storage gate. When the Mesh
 * record cannot be read, nothing is deleted this launch.
 */
export function installOwnedDataCleanupRetry(): () => void {
  let done = false;
  let unsubscribe: (() => void) | undefined;
  const run = () => {
    if (done || !appAtomRegistry.get(environmentCatalog.catalogValueAtom).isReady) return;
    done = true;
    unsubscribe?.();
    void registeredEnvironments()
      .then((registered) =>
        ownedDataCleanup.retryLeftovers((environmentId) => registered.has(environmentId)),
      )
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
