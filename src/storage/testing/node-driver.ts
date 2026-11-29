import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import { serialQueue } from "../context";
import { CONNECTION_PRAGMAS, type SqlDriver, type SqlExecutor, type SqlValue } from "../sql";

/** Where the driver is: before `BEGIN`, before a statement, before `COMMIT`, after `COMMIT`. */
export type StepKind = "begin" | "statement" | "commit" | "committed";

/**
 * `SqlDriver` over Node's built-in SQLite (also provided by bun), for tests:
 * the same SQL the app runs through expo-sqlite, against a real database file
 * or `:memory:`.
 *
 * `failAfter` injects a failure: the driver throws instead of running the
 * statement after that many more statements, which aborts the surrounding
 * transaction like a crash before `COMMIT` (nothing of it persists).
 * `onStep` sees every step with its per-kind count; the crash test kills the
 * process from it. `autocommit` breaks atomicity on purpose (every statement
 * commits on its own), as the crash test's negative control.
 */
export class NodeSqliteDriver implements SqlDriver {
  readonly db: DatabaseSync;
  private readonly serial = serialQueue();
  private failAfterStatements: number | null = null;
  private readonly counts: Record<StepKind, number> = {
    begin: 0,
    statement: 0,
    commit: 0,
    committed: 0,
  };

  constructor(
    path: string,
    private readonly options: {
      readonly onStep?: (kind: StepKind, count: number) => void;
      readonly autocommit?: boolean;
    } = {},
  ) {
    // getBuiltinModule keeps Jest's module registry out of the way of a
    // prefix-only core module.
    const sqlite = process.getBuiltinModule("node:sqlite");
    this.db = new sqlite.DatabaseSync(path);
    for (const pragma of CONNECTION_PRAGMAS) this.db.exec(pragma);
  }

  /** Statements run so far (including `COMMIT`). */
  get statements(): number {
    return this.counts.statement + this.counts.commit;
  }

  /** The next statement after `count` more succeed throws `InjectedFailure`. */
  failAfter(count: number | null): void {
    this.failAfterStatements = count;
  }

  private step(kind: StepKind): void {
    this.options.onStep?.(kind, ++this.counts[kind]);
    if (kind === "begin" || kind === "committed" || this.failAfterStatements === null) return;
    if (this.failAfterStatements === 0) {
      this.failAfterStatements = null;
      throw new InjectedFailure();
    }
    this.failAfterStatements--;
  }

  private readonly direct: SqlExecutor = {
    exec: async (sql) => {
      this.step("statement");
      this.db.exec(sql);
    },
    run: async (sql, params = []) => {
      this.step("statement");
      const result = this.db.prepare(sql).run(...(params as SQLInputValue[]));
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    get: async <T>(sql: string, params: readonly SqlValue[] = []) => {
      this.step("statement");
      return (this.db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined) ?? null;
    },
    all: async <T>(sql: string, params: readonly SqlValue[] = []) => {
      this.step("statement");
      return this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
  };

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
      this.step("begin");
      if (!this.options.autocommit) this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await task(this.direct);
        this.step("commit");
        if (!this.options.autocommit) this.db.exec("COMMIT");
        this.step("committed");
        return result;
      } catch (error) {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    await this.serial(async () => this.db.close());
  }
}

export class InjectedFailure extends Error {
  override readonly name = "InjectedFailure";
  constructor() {
    super("Injected storage failure");
  }
}
