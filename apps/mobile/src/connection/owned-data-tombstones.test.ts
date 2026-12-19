import type { EnvironmentId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { memoryDocuments } from "../persistence/protected-documents";
import { makeOwnedDataCleanup, registeredEnvironmentIds } from "./owned-data-tombstones";

const forgotten = "environment-forgotten" as EnvironmentId;

/** A cleanup over memory documents whose `outbox` delete fails `outboxFailures` times. */
function harness(outboxFailures: number) {
  const documents = memoryDocuments();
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
  return { cleanup, documents, deleted };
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

    await test.cleanup.retryLeftovers(() => false);
    // Each delete tolerates what is already gone, so running the drafts' again is harmless.
    expect(test.deleted.sort()).toEqual([
      `drafts:${forgotten}`,
      `drafts:${forgotten}`,
      `outbox:${forgotten}`,
    ]);
    expect([...test.documents.entries.keys()]).toEqual([]);
  });

  it("drops the tombstone of an environment registered again, without deleting its new data", async () => {
    const test = harness(1);
    await test.cleanup.clear(forgotten);
    test.deleted.length = 0;

    await test.cleanup.retryLeftovers((environmentId) => environmentId === forgotten);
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

  it("counts a machine the stored Mesh record has as registered before the follower adds it", () => {
    const registered = registeredEnvironmentIds(["environment-saved"], {
      machines: [{ environmentId: "environment-paired-again" }],
      retired: [{ environmentId: "environment-retired" }],
      forgetting: [{ environmentId: "environment-being-forgotten" }],
    });
    expect([...registered].sort()).toEqual([
      "environment-being-forgotten",
      "environment-paired-again",
      "environment-retired",
      "environment-saved",
    ]);
    expect(registeredEnvironmentIds([], undefined).size).toBe(0);
  });
});
