import type { SQLiteDatabase } from "expo-sqlite";

import { storageGate } from "../lib/storageGate";

/**
 * Small documents the app keeps across launches (drafts, outboxes, review drafts, incoming
 * shares, the voice grant), stored in the client database, which is SQLCipher under the vault's key
 * (section 9.3 of .noli-port/PORT-PLAN.md), not as plaintext files. Names are paths such as
 * `thread-outbox/<id>.json`; a prefix lists or removes a folder.
 */
export interface ProtectedDocuments {
  readonly read: (name: string) => Promise<string | null>;
  readonly write: (name: string, payload: string) => Promise<void>;
  readonly remove: (name: string) => Promise<void>;
  /** The documents whose names start with `prefix`, in name order. */
  readonly list: (
    prefix: string,
  ) => Promise<ReadonlyArray<{ readonly name: string; readonly payload: string }>>;
  readonly removeAll: (prefix: string) => Promise<void>;
  /** Synchronous reads and writes, for callers that must fail or succeed in the same tick. They
   * throw before storage has opened. */
  readonly readSync: (name: string) => string | null;
  readonly writeSync: (name: string, payload: string) => void;
}

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS client_documents (
  name TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;`;

/** `prefix` as a LIKE pattern that matches it literally. */
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

const UPSERT = `INSERT INTO client_documents (name, payload, updated_at) VALUES (?, ?, ?)
  ON CONFLICT (name) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`;

/**
 * Documents in `open`'s database; the table is created on first use. `opened` gives the same
 * database synchronously once it is open.
 */
export function databaseDocuments(
  open: () => Promise<SQLiteDatabase>,
  opened: () => SQLiteDatabase | undefined,
): ProtectedDocuments {
  let ready: Promise<SQLiteDatabase> | undefined;
  let createdSync: SQLiteDatabase | undefined;
  const databaseSync = () => {
    const handle = opened();
    if (handle === undefined) throw new Error("Storage is not open yet.");
    if (createdSync !== handle) {
      handle.execSync(CREATE_TABLE);
      createdSync = handle;
    }
    return handle;
  };
  const database = () => {
    ready ??= open().then(async (handle) => {
      await handle.execAsync(CREATE_TABLE);
      return handle;
    });
    // A failed open or create is tried again on the next call.
    ready.catch(() => (ready = undefined));
    return ready;
  };
  return {
    read: async (name) =>
      (
        await (
          await database()
        ).getFirstAsync<{ readonly payload: string }>(
          "SELECT payload FROM client_documents WHERE name = ?",
          name,
        )
      )?.payload ?? null,
    write: async (name, payload) => {
      await (await database()).runAsync(UPSERT, name, payload, Date.now());
    },
    remove: async (name) => {
      await (await database()).runAsync("DELETE FROM client_documents WHERE name = ?", name);
    },
    list: async (prefix) =>
      (await database()).getAllAsync<{ readonly name: string; readonly payload: string }>(
        "SELECT name, payload FROM client_documents WHERE name LIKE ? ESCAPE '\\' ORDER BY name",
        likePrefix(prefix),
      ),
    removeAll: async (prefix) => {
      await (
        await database()
      ).runAsync("DELETE FROM client_documents WHERE name LIKE ? ESCAPE '\\'", likePrefix(prefix));
    },
    readSync: (name) =>
      databaseSync().getFirstSync<{ readonly payload: string }>(
        "SELECT payload FROM client_documents WHERE name = ?",
        name,
      )?.payload ?? null,
    writeSync: (name, payload) => {
      databaseSync().runSync(UPSERT, name, payload, Date.now());
    },
  };
}

/** Documents kept in memory, for tests. */
export function memoryDocuments(): ProtectedDocuments & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  const named = (prefix: string) =>
    [...entries.keys()].filter((name) => name.startsWith(prefix)).sort();
  return {
    entries,
    read: async (name) => entries.get(name) ?? null,
    write: async (name, payload) => {
      entries.set(name, payload);
    },
    remove: async (name) => {
      entries.delete(name);
    },
    list: async (prefix) => named(prefix).map((name) => ({ name, payload: entries.get(name)! })),
    removeAll: async (prefix) => {
      for (const name of named(prefix)) entries.delete(name);
    },
    readSync: (name) => entries.get(name) ?? null,
    writeSync: (name, payload) => {
      entries.set(name, payload);
    },
  };
}

let current: ProtectedDocuments | undefined;

/** The app's documents, in the storage gate's database. */
export function protectedDocuments(): ProtectedDocuments {
  current ??= databaseDocuments(
    () => storageGate.whenStorageOpened().then((storage) => storage.database),
    () => storageGate.openedStorage()?.database,
  );
  return current;
}

/** Tests only: puts `documents` in place of the database's. */
export function setProtectedDocumentsForTests(documents: ProtectedDocuments | undefined): void {
  current = documents;
}
