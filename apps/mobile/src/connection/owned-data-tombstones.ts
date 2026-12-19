import { safeErrorLogAttributes } from "@noli/client-runtime/errors";
import type { EnvironmentId } from "@noli/contracts";

import type { ProtectedDocuments } from "../persistence/protected-documents";

const TOMBSTONE_PREFIX = "owned-data-tombstones/";

const tombstoneName = (environmentId: EnvironmentId) =>
  `${TOMBSTONE_PREFIX}${encodeURIComponent(environmentId)}`;

/** Where an environment with a leftover tombstone stands now. */
export type EnvironmentStanding = "registered" | "forgetting" | "removed";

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

  const running = new Map<EnvironmentId, Promise<boolean>>();

  /**
   * True when everything was deleted and the tombstone is gone. A clear already running for the
   * same environment is joined, so one cannot remove the tombstone while the other still fails.
   */
  function clear(environmentId: EnvironmentId): Promise<boolean> {
    const current = running.get(environmentId);
    if (current) return current;
    const next = clearOnce(environmentId).finally(() => running.delete(environmentId));
    running.set(environmentId, next);
    return next;
  }

  async function clearOnce(environmentId: EnvironmentId): Promise<boolean> {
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
   * Finishes cleanups a failure or a kill left. An environment registered again since keeps what it
   * has now: its tombstone is dropped without deleting anything, unless a cleanup of it is running.
   * One a Forget still being finished owns is left to that Forget, whose removal cleans up again.
   */
  async function retryLeftovers(standing: (environmentId: EnvironmentId) => EnvironmentStanding) {
    for (const entry of await documents().list(TOMBSTONE_PREFIX)) {
      const environmentId = decodeURIComponent(
        entry.name.slice(TOMBSTONE_PREFIX.length),
      ) as EnvironmentId;
      switch (standing(environmentId)) {
        case "registered":
          if (!running.has(environmentId)) await documents().remove(entry.name);
          break;
        case "forgetting":
          break;
        case "removed":
          await clear(environmentId);
          break;
      }
    }
  }

  return { clear, retryLeftovers };
}

/**
 * Where an environment stands, from the saved catalog and the stored Mesh record. The follower
 * registers Mesh machines only after the catalog loads, so the catalog alone would miss a machine
 * paired again. A Forget still to finish is the follower's. Undefined when the record cannot be
 * read whole: nothing is deleted then.
 */
export function environmentStandings(
  catalog: Iterable<string>,
  meshRecord: {
    readonly document: {
      readonly machines: ReadonlyArray<{ readonly environmentId: string }>;
      readonly retired: ReadonlyArray<{ readonly environmentId: string }>;
      readonly forgetting?: ReadonlyArray<{ readonly environmentId: string }>;
    };
    readonly whole: boolean;
  } | null,
): ((environmentId: string) => EnvironmentStanding) | undefined {
  if (meshRecord !== null && !meshRecord.whole) return undefined;
  const document = meshRecord?.document;
  const forgetting = new Set((document?.forgetting ?? []).map((entry) => entry.environmentId));
  const registered = new Set<string>([
    ...catalog,
    ...[...(document?.machines ?? []), ...(document?.retired ?? [])].map(
      (entry) => entry.environmentId,
    ),
  ]);
  return (environmentId) =>
    forgetting.has(environmentId)
      ? "forgetting"
      : registered.has(environmentId)
        ? "registered"
        : "removed";
}
