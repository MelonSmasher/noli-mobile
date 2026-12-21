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
  // What happened, in order: each write tried, each pause, and whether a tombstone was there when
  // the outbox delete started.
  const events: string[] = [];
  const documents = {
    ...memory,
    write: async (name: string, payload: string) => {
      if (failingWrites > 0) {
        failingWrites -= 1;
        events.push("write failed");
        throw new Error("could not write");
      }
      events.push("write");
      await memory.write(name, payload);
    },
  };
  const deleted: string[] = [];
  const warnings: Array<Readonly<Record<string, unknown>>> = [];
  let failures = outboxFailures;
  const cleanup = makeOwnedDataCleanup({
    documents: () => documents,
    clears: {
      outbox: async (environmentId) => {
        events.push(memory.entries.size > 0 ? "delete, recorded" : "delete, unrecorded");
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
    warn: (message, attributes) => {
      if (message.startsWith("Could not record")) warnings.push(attributes);
    },
    pause: async () => {
      events.push("pause");
    },
  });
  return { cleanup, documents: memory, deleted, events, warnings };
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

  it("pauses before the second write, and deletes only once that write has landed", async () => {
    const test = harness(0, 1);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(true);
    expect(test.events).toEqual(["write failed", "pause", "write", "delete, recorded"]);
  });

  it("writes no third time when an earlier write landed and a delete failed", async () => {
    const test = harness(1, 1);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(false);
    expect(test.events.filter((event) => event.startsWith("write"))).toEqual([
      "write failed",
      "write",
    ]);
    expect(test.warnings).toEqual([]);
  });

  it("leaves no record when all three writes and a delete fail, and says which writes failed", async () => {
    const test = harness(1, 3);
    await expect(test.cleanup.clear(forgotten)).resolves.toBe(false);
    expect([...test.documents.entries.keys()]).toEqual([]);
    expect(test.warnings.map((attributes) => attributes.stage)).toEqual([
      "before-deletes",
      "after-failed-delete",
    ]);
  });

  it("keeps finishing leftovers past one whose tombstone can't be removed", async () => {
    const documents = memoryDocuments();
    const other = "environment-other" as EnvironmentId;
    await documents.write("owned-data-tombstones/environment-forgotten", "{}");
    await documents.write("owned-data-tombstones/environment-other", "{}");
    const failing = {
      ...documents,
      remove: async (name: string) => {
        if (name.endsWith(forgotten)) throw new Error("database locked");
        await documents.remove(name);
      },
    };
    // A name that won't decode is passed over too.
    await documents.write("owned-data-tombstones/%E0%A4%A", "{}");
    const warned: unknown[] = [];
    const cleanup = makeOwnedDataCleanup({
      documents: () => failing,
      clears: {},
      warn: (_message, attributes) => void warned.push(attributes.environmentId),
      pause: async () => {},
    });
    await cleanup.retryLeftovers((environmentId) =>
      environmentId === other || environmentId === forgotten ? "registered" : "removed",
    );
    expect([...documents.entries.keys()].sort()).toEqual([
      "owned-data-tombstones/%E0%A4%A",
      "owned-data-tombstones/environment-forgotten",
    ]);
    expect(warned.sort()).toEqual([forgotten, "owned-data-tombstones/%E0%A4%A"]);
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
      pause: async () => {},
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
