import { safeErrorLogAttributes } from "@noli/client-runtime/errors";
import type { EnvironmentId } from "@noli/contracts";

import type { ProtectedDocuments } from "../persistence/protected-documents";

const TOMBSTONE_PREFIX = "owned-data-tombstones/";

const tombstoneName = (environmentId: EnvironmentId) =>
  `${TOMBSTONE_PREFIX}${encodeURIComponent(environmentId)}`;

/** One kind of data a removed environment leaves on this phone, and how to delete it. */
export type OwnedDataClear = (environmentId: EnvironmentId) => Promise<void>;

export interface OwnedDataCleanupDependencies {
  readonly documents: () => ProtectedDocuments;
  readonly clears: Readonly<Record<string, OwnedDataClear>>;
  readonly warn: (message: string, attributes: Readonly<Record<string, unknown>>) => void;
}

/**
 * Deleting what a removed environment owns, so it can be confirmed: a tombstone is written before
 * anything is deleted and removed only once every delete has succeeded. A tombstone left by a
 * failure or a kill is finished at the next launch (`retryLeftovers`). Each delete tolerates what
 * is already gone.
 */
export function makeOwnedDataCleanup(dependencies: OwnedDataCleanupDependencies) {
  const { documents, clears, warn } = dependencies;

  /** True when everything was deleted and the tombstone is gone. */
  async function clear(environmentId: EnvironmentId): Promise<boolean> {
    try {
      await documents().write(tombstoneName(environmentId), JSON.stringify({ environmentId }));
    } catch (cause) {
      // The deletes still run; only a failure among them would go unretried.
      warn("Could not record a pending cleanup of environment-owned data.", {
        environmentId,
        ...safeErrorLogAttributes(cause),
      });
    }
    // Each delete settles on its own: a failure must not interrupt one still running.
    const results = await Promise.allSettled(
      Object.entries(clears).map(async ([operation, run]) => {
        try {
          await run(environmentId);
        } catch (cause) {
          warn("Could not clear mobile environment-owned data.", {
            environmentId,
            operation,
            ...safeErrorLogAttributes(cause),
          });
          throw cause;
        }
      }),
    );
    if (results.some((result) => result.status === "rejected")) return false;
    try {
      await documents().remove(tombstoneName(environmentId));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Finishes cleanups a failure or a kill left. An environment registered again since keeps what
   * it has now: its tombstone is dropped without deleting anything.
   */
  async function retryLeftovers(isRegistered: (environmentId: EnvironmentId) => boolean) {
    for (const entry of await documents().list(TOMBSTONE_PREFIX)) {
      const environmentId = decodeURIComponent(
        entry.name.slice(TOMBSTONE_PREFIX.length),
      ) as EnvironmentId;
      if (isRegistered(environmentId)) {
        await documents().remove(entry.name);
      } else {
        await clear(environmentId);
      }
    }
  }

  return { clear, retryLeftovers };
}
