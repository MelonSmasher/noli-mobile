import type { SQLiteBindValue, SQLiteDatabase } from "expo-sqlite";

import { serialQueue } from "../context";
import { CONNECTION_PRAGMAS, type SqlDriver, type SqlExecutor, type SqlValue } from "../sql";

/**
 * `SqlDriver` over one expo-sqlite connection. Transactions run on that
 * connection (`BEGIN IMMEDIATE` ... `COMMIT`), serialized with every other
 * statement of this driver, rather than through `withExclusiveTransactionAsync`,
 * which opens a new connection per transaction without this connection's
 * pragmas (foreign keys among them).
 */
export class ExpoSqliteDriver implements SqlDriver {
  private readonly serial = serialQueue();
  private readonly direct: SqlExecutor;

  private constructor(private readonly db: SQLiteDatabase) {
    this.direct = {
      exec: (sql) => db.execAsync(sql),
      run: async (sql, params = []) => {
        const result = await db.runAsync(sql, params as SQLiteBindValue[]);
        return { changes: result.changes, lastInsertRowId: result.lastInsertRowId };
      },
      get: <T>(sql: string, params: readonly SqlValue[] = []) =>
        db.getFirstAsync<T>(sql, params as SQLiteBindValue[]),
      all: <T>(sql: string, params: readonly SqlValue[] = []) =>
        db.getAllAsync<T>(sql, params as SQLiteBindValue[]),
    };
  }

  /** Configures an open connection; the driver owns it from here on. */
  static async create(db: SQLiteDatabase): Promise<ExpoSqliteDriver> {
    for (const pragma of CONNECTION_PRAGMAS) await db.execAsync(pragma);
    return new ExpoSqliteDriver(db);
  }

  exec(sql: string): Promise<void> {
    return this.serial(() => this.direct.exec(sql));
  }
  run(sql: string, params?: readonly SqlValue[]) {
    return this.serial(() => this.direct.run(sql, params));
  }
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | null> {
    return this.serial(() => this.direct.get<T>(sql, params));
  }
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]> {
    return this.serial(() => this.direct.all<T>(sql, params));
  }

  transaction<T>(task: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      await this.db.execAsync("BEGIN IMMEDIATE");
      try {
        const result = await task(this.direct);
        await this.db.execAsync("COMMIT");
        return result;
      } catch (error) {
        try {
          await this.db.execAsync("ROLLBACK");
        } catch {
          // SQLite already rolled back (an interrupted or failed COMMIT); keep the original error.
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.serial(() => this.db.closeAsync());
  }
}
