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
  /** Synchronous reads and writes, for callers that must fail or succeed in the same tick. They
   * throw before storage has opened. */
  readonly readSync: (name: string) => string | null;
  readonly writeSync: (name: string, payload: string) => void;
}

// The table is created by the database's migration (mobile-database.ts), which the storage gate
// runs before it hands the database out.
const UPSERT = `INSERT INTO client_documents (name, payload, updated_at) VALUES (?, ?, ?)
  ON CONFLICT (name) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`;
// An exact, case-sensitive prefix: LIKE would ignore ASCII case and need its wildcards escaped.
const UNDER_PREFIX = "substr(name, 1, length(?1)) = ?1";

/**
 * Documents in `open`'s database. `opened` gives the same database synchronously once it is open.
 */
export function databaseDocuments(
  open: () => Promise<SQLiteDatabase>,
  opened: () => SQLiteDatabase | undefined,
): ProtectedDocuments {
  let ready: Promise<SQLiteDatabase> | undefined;
  const database = () => {
    ready ??= open();
    // A failed open is tried again on the next call.
    ready.catch(() => (ready = undefined));
    return ready;
  };
  const databaseSync = () => {
    const handle = opened();
    if (handle === undefined) throw new Error("Storage is not open yet.");
    return handle;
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
        `SELECT name, payload FROM client_documents WHERE ${UNDER_PREFIX} ORDER BY name`,
        prefix,
      ),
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
