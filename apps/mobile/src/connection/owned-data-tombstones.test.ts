import type { EnvironmentId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { memoryDocuments } from "../persistence/protected-documents";
import { makeOwnedDataCleanup } from "./owned-data-tombstones";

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
});
