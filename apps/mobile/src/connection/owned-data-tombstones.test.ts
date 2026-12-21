import type { EnvironmentId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { memoryDocuments } from "../persistence/protected-documents";
import { environmentStandings, makeOwnedDataCleanup } from "./owned-data-tombstones";

const forgotten = "environment-forgotten" as EnvironmentId;

/**
 * A cleanup over memory documents whose `outbox` delete fails `outboxFailures` times and whose
 * first `writeFailures` writes fail.
 */
function harness(outboxFailures: number, writeFailures = 0) {
  const memory = memoryDocuments();
  let failingWrites = writeFailures;
  const documents = {
    ...memory,
    write: async (name: string, payload: string) => {
      if (failingWrites > 0) {
        failingWrites -= 1;
        throw new Error("could not write");
      }
      await memory.write(name, payload);
    },
  };
  const deleted: string[] = [];
  let failures = outboxFailures;
  const cleanup = makeOwnedDataCleanup({
    documents: () => documents,
    clears: {
      outbox: async (environmentId) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("could not delete the outbox");
        }
        deleted.push(`outbox:${environmentId}`);
      },
      drafts: async (environmentId) => {
        deleted.push(`drafts:${environmentId}`);
      },
    },
    warn: () => {},
  });
  return { cleanup, documents: memory, deleted };
}

describe("owned-data tombstones", () => {
  it("removes the tombstone once every delete has succeeded", async () => {
    const test = harness(0);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(true);
    expect(test.deleted.sort()).toEqual([`drafts:${forgotten}`, `outbox:${forgotten}`]);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("keeps the tombstone of a cleanup that failed partway, and the next launch finishes it", async () => {
    const test = harness(1);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(false);
    // The drafts went; the outbox did not, so the tombstone stays for the next launch.
    expect(test.deleted).toEqual([`drafts:${forgotten}`]);
    expect([...test.documents.entries.keys()]).toEqual([
      "owned-data-tombstones/environment-forgotten",
    ]);

    await test.cleanup.retryLeftovers(() => "removed");
    // Each delete tolerates what is already gone, so running the drafts' again is harmless.
    expect(test.deleted.sort()).toEqual([
      `drafts:${forgotten}`,
      `drafts:${forgotten}`,
      `outbox:${forgotten}`,
    ]);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("tries the tombstone again before deleting, so one failed write still leaves a record", async () => {
    const test = harness(1, 1);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(false);
    expect([...test.documents.entries.keys()]).toEqual([
      "owned-data-tombstones/environment-forgotten",
    ]);
  });

  it("records an unrecorded cleanup once a delete fails, so the next launch finishes it", async () => {
    // Both writes before the deletes fail; the outbox delete fails; the write after it succeeds.
    const test = harness(1, 2);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(false);
    expect([...test.documents.entries.keys()]).toEqual([
      "owned-data-tombstones/environment-forgotten",
    ]);
    await test.cleanup.retryLeftovers(() => "removed");
    expect(test.deleted).toContain(`outbox:${forgotten}`);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("finishes without a tombstone when every delete succeeds though none could be written", async () => {
    const test = harness(0, 2);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(true);
    expect(test.deleted.sort()).toEqual([`drafts:${forgotten}`, `outbox:${forgotten}`]);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("drops the tombstone of an environment registered again, without deleting its new data", async () => {
    const test = harness(1);
    await test.cleanup.clear(forgotten);
    test.deleted.length = 0;

    await test.cleanup.retryLeftovers((environmentId) =>
      environmentId === forgotten ? "registered" : "removed",
    );
    expect(test.deleted).toEqual([]);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("still deletes when the tombstone cannot be written", async () => {
    const test = harness(0);
    const documents = {
      ...test.documents,
      write: async () => {
        throw new Error("database locked");
      },
    };
    const cleanup = makeOwnedDataCleanup({
      documents: () => documents,
      clears: { drafts: async () => void test.deleted.push("drafts") },
      warn: () => {},
    });
    await expect(cleanup.clear(forgotten)).resolves.toBe(true);
    expect(test.deleted).toEqual(["drafts"]);
  });

  it("joins a cleanup already running for the same environment", async () => {
    const documents = memoryDocuments();
    const release = Promise.withResolvers<void>();
    let runs = 0;
    const cleanup = makeOwnedDataCleanup({
      documents: () => documents,
      clears: {
        outbox: async () => {
          runs += 1;
          await release.promise;
        },
      },
      warn: () => {},
    });
    const first = cleanup.clear(forgotten);
    const second = cleanup.clear(forgotten);
    expect(second).toBe(first);
    release.resolve();
    await expect(first).resolves.toBe(true);
    expect(runs).toBe(1);
  });

  it("leaves a Forget still being finished to the follower, tombstone and all", async () => {
    const test = harness(1);
    await test.cleanup.clear(forgotten);
    test.deleted.length = 0;

    await test.cleanup.retryLeftovers(() => "forgetting");
    expect(test.deleted).toEqual([]);
    expect([...test.documents.entries.keys()]).toEqual([
      "owned-data-tombstones/environment-forgotten",
    ]);
  });

  it("keeps the tombstone of a registered environment while a cleanup of it is still running", async () => {
    const documents = memoryDocuments();
    const release = Promise.withResolvers<void>();
    const cleanup = makeOwnedDataCleanup({
      documents: () => documents,
      clears: {
        outbox: async () => {
          await release.promise;
          throw new Error("could not delete the outbox");
        },
      },
      warn: () => {},
    });
    const running = cleanup.clear(forgotten);
    await Promise.resolve();
    await cleanup.retryLeftovers(() => "registered");
    expect([...documents.entries.keys()]).toEqual(["owned-data-tombstones/environment-forgotten"]);

    release.resolve();
    await expect(running).resolves.toBe(false);
    // The failed cleanup still has its tombstone for the next launch.
    expect([...documents.entries.keys()]).toEqual(["owned-data-tombstones/environment-forgotten"]);
  });

  it("reads where each environment stands from the catalog and the stored Mesh record", () => {
    const standing = environmentStandings(["environment-saved"], {
      document: {
        machines: [{ environmentId: "environment-paired-again" }],
        retired: [{ environmentId: "environment-retired" }],
        forgetting: [{ environmentId: "environment-being-forgotten" }],
      },
      whole: true,
    })!;
    // The follower adds Mesh machines after the catalog loads; the stored record already has them.
    expect(standing("environment-paired-again")).toBe("registered");
    expect(standing("environment-retired")).toBe("registered");
    expect(standing("environment-saved")).toBe("registered");
    expect(standing("environment-being-forgotten")).toBe("forgetting");
    expect(standing("environment-gone")).toBe("removed");
    expect(environmentStandings([], null)!("environment-gone")).toBe("removed");
  });

  it("deletes nothing while the stored Mesh record cannot be read whole", () => {
    expect(
      environmentStandings([], { document: { machines: [], retired: [] }, whole: false }),
    ).toBeUndefined();
  });
});
