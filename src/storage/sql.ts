/**
 * The SQLite surface the storage layer needs. The app implements it over
 * expo-sqlite (`native/expo-driver.ts`); tests implement it over Node's
 * built-in SQLite (`testing/node-driver.ts`) and run the identical SQL.
 *
 * The connection is the cache vault's encryption seam: the cache key never
 * reaches JavaScript, so a keyed connection is opened natively and handed to
 * the store as another `SqlDriver`. Nothing in the store issues key pragmas.
 */
export type SqlValue = string | number | null | Uint8Array;

export interface SqlRunResult {
  readonly changes: number;
  readonly lastInsertRowId: number;
}

export interface SqlExecutor {
  /** Runs one or more statements without parameters (DDL, pragmas). */
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlValue[]): Promise<SqlRunResult>;
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | null>;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
}

export interface SqlDriver extends SqlExecutor {
  /**
   * Runs `task` in one exclusive transaction (`BEGIN IMMEDIATE`). It commits
   * when `task` resolves and rolls back when it throws; either way nothing of
   * a failed task is visible afterwards.
   */
  transaction<T>(task: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Connection settings every driver applies before use. WAL keeps readers off
 * the writer; `synchronous = FULL` makes a commit durable before it returns,
 * which the operation journal relies on (an intent must be on disk before its
 * command is dispatched). `secure_delete` overwrites deleted content, so a
 * forgotten server or a sent draft does not linger in free pages.
 */
export const CONNECTION_PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = FULL",
  "PRAGMA foreign_keys = ON",
  "PRAGMA secure_delete = ON",
  "PRAGMA busy_timeout = 5000",
] as const;
