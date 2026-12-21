import { describe, expect, it } from "vite-plus/test";
import type { SQLiteDatabase } from "expo-sqlite";

import { databaseDocuments } from "./protected-documents";

/** expo-sqlite's surface the store uses, over Node's SQLite. */
async function sqliteDatabase(): Promise<SQLiteDatabase> {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  // The table the client database's migration makes.
  sqlite.exec(
    "CREATE TABLE client_documents (name TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID",
  );
  const database = {
    execAsync: async (sql: string) => void sqlite.exec(sql),
    execSync: (sql: string) => void sqlite.exec(sql),
    runAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).run(...args),
    runSync: (sql: string, ...args: Array<string | number>) => sqlite.prepare(sql).run(...args),
    getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).get(...args) ?? null,
    getFirstSync: (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).all(...args),
  };
  return database as unknown as SQLiteDatabase;
}

describe("protected documents", () => {
  it("reads, replaces, lists by folder and removes documents in the database", async () => {
    const database = await sqliteDatabase();
    const documents = databaseDocuments(
      async () => database,
      () => database,
    );
    expect(await documents.read("composer-drafts/drafts.json")).toBeNull();

    await documents.write("composer-drafts/drafts.json", '{"drafts":{}}');
    await documents.write("composer-drafts/drafts.json", '{"drafts":{"a":1}}');
    await documents.write("thread-outbox/b.json", "b");
    await documents.write("thread-outbox/a.json", "a");
    // A folder name is matched exactly: `_` is no wildcard, and case counts.
    await documents.write("thread_outbox/x.json", "not the outbox");
    await documents.write("Thread-Outbox/y.json", "not the outbox either");

    expect(await documents.read("composer-drafts/drafts.json")).toBe('{"drafts":{"a":1}}');
    expect(await documents.list("thread-outbox/")).toEqual([
      { name: "thread-outbox/a.json", payload: "a" },
      { name: "thread-outbox/b.json", payload: "b" },
    ]);
    expect((await documents.list("thread_outbox/")).map((entry) => entry.name)).toEqual([
      "thread_outbox/x.json",
    ]);

    await documents.remove("thread-outbox/a.json");
    expect((await documents.list("thread-outbox/")).map((entry) => entry.name)).toEqual([
      "thread-outbox/b.json",
    ]);
    expect(await documents.read("thread_outbox/x.json")).toBe("not the outbox");
  });

  it("reads and writes synchronously once storage is open, and refuses before", async () => {
    const database = await sqliteDatabase();
    let opened: SQLiteDatabase | undefined;
    const documents = databaseDocuments(
      async () => database,
      () => opened,
    );
    expect(() => documents.writeSync("voice-audio-grant-id", "grant-1")).toThrow(
      "Storage is not open yet.",
    );

    opened = database;
    documents.writeSync("voice-audio-grant-id", "grant-1");
    expect(documents.readSync("voice-audio-grant-id")).toBe("grant-1");
    expect(await documents.read("voice-audio-grant-id")).toBe("grant-1");
  });

  it("tries the database again after an open that failed", async () => {
    const database = await sqliteDatabase();
    let fail = true;
    const documents = databaseDocuments(
      async () => {
        if (fail) throw new Error("not open yet");
        return database;
      },
      () => undefined,
    );
    await expect(documents.read("a")).rejects.toThrow("not open yet");
    fail = false;
    await expect(documents.read("a")).resolves.toBeNull();
  });
});
