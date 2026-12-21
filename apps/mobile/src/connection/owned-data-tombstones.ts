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
  /** Waits between the two writes before the deletes, so the database's passing write lock can clear. */
  readonly pause?: () => Promise<void>;
}

const RECORD_RETRY_PAUSE_MS = 100;

/**
 * A tombstone is written (tried twice) before anything is deleted, again after a delete fails if
 * it wasn't, and removed once every delete succeeds; the next launch finishes what a failure or a
 * kill left (`retryLeftovers`). Each delete tolerates what is already gone.
 */
export function makeOwnedDataCleanup(dependencies: OwnedDataCleanupDependencies) {
  const { documents, clears, warn } = dependencies;
  const pause =
    dependencies.pause ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, RECORD_RETRY_PAUSE_MS)));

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

  /**
   * Writes the tombstone, trying `attempts` times with a pause between; false when every write
   * failed. `stage` tells the two warnings apart.
   */
  async function record(
    environmentId: EnvironmentId,
    attempts: number,
    stage: "before-deletes" | "after-failed-delete",
  ): Promise<boolean> {
    let failure: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await pause();
      try {
        await documents().write(tombstoneName(environmentId), JSON.stringify({ environmentId }));
        return true;
      } catch (cause) {
        failure = cause;
      }
    }
    warn("Could not record a pending cleanup of environment-owned data.", {
      environmentId,
      stage,
      ...safeErrorLogAttributes(failure),
    });
    return false;
  }

  async function clearOnce(environmentId: EnvironmentId): Promise<boolean> {
    // The deletes run either way: refusing them would leave the data with no record either.
    const recorded = await record(environmentId, 2, "before-deletes");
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
    if (results.some((result) => result.status === "rejected")) {
      // Unrecorded and unfinished: one more write, so the next launch still finishes it.
      if (!recorded) await record(environmentId, 1, "after-failed-delete");
      return false;
    }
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
      // One that fails, even a name that won't decode, waits for the next launch; it doesn't hold
      // back the rest.
      let environmentId: EnvironmentId | undefined;
      try {
        environmentId = decodeURIComponent(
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
      } catch (cause) {
        warn("Could not finish a pending cleanup of environment-owned data.", {
          environmentId: environmentId ?? entry.name,
          ...safeErrorLogAttributes(cause),
        });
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
