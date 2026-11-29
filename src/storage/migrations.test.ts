import { migrate, MIGRATIONS, SchemaError, type Migration } from "./migrations";
import { InjectedFailure, NodeSqliteDriver } from "./testing/node-driver";
import { PHONE, server, TestStorage } from "./testing/harness";

const TABLES = [
  "attachments",
  "child_histories",
  "child_rosters",
  "draft_sends",
  "drafts",
  "namespaces",
  "operations",
  "project_icons",
  "schema_migrations",
  "share_imports",
  "shell_rows",
  "shells",
  "snapshots",
  "thread_items",
  "threads",
];

async function tables(driver: NodeSqliteDriver): Promise<string[]> {
  const rows = await driver.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

const LATEST = MIGRATIONS.length;

/** A later schema step, as a future build would add it. */
const V2: Migration = {
  version: LATEST + 1,
  name: "pinned threads",
  up: "ALTER TABLE threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
  down: "ALTER TABLE threads DROP COLUMN pinned",
};

describe("schema migrations", () => {
  let harness: TestStorage;
  beforeEach(() => (harness = new TestStorage()));
  afterEach(() => harness.dispose());

  it("creates the whole schema from an empty database, consistently", async () => {
    const driver = new NodeSqliteDriver(harness.databasePath);
    expect(await migrate(driver)).toEqual({ from: 0, to: MIGRATIONS.length });
    expect(await tables(driver)).toEqual(TABLES);
    expect(await driver.get("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });
    expect(await driver.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await driver.get("PRAGMA user_version")).toEqual({ user_version: LATEST });
    // Opening again is a no-op.
    expect(await migrate(driver)).toEqual({ from: LATEST, to: LATEST });
    await driver.close();
  });

  it("upgrades a database of the previous version and keeps its data", async () => {
    const storage = await harness.open();
    const ns = await storage.bindServer(server("mac-a", "server-1"));
    await storage.drafts.save(
      ns,
      { kind: "new_thread", projectId: "p1" },
      {
        text: "kept across the upgrade",
        attachments: [],
      },
    );
    await storage.close();

    const upgraded = await harness.open({ migrations: [...MIGRATIONS, V2] });
    expect(await harness.driver!.get("PRAGMA user_version")).toEqual({ user_version: LATEST + 1 });
    expect(await upgraded.drafts.load(ns, { kind: "new_thread", projectId: "p1" })).toMatchObject({
      text: "kept across the upgrade",
    });
    const columns = await harness.driver!.all<{ name: string }>("PRAGMA table_info(threads)");
    expect(columns.map((column) => column.name)).toContain("pinned");
    await upgraded.close();
  });

  it("rolls back steps of a newer build with the down script it recorded", async () => {
    const newer = await harness.open({ migrations: [...MIGRATIONS, V2] });
    const ns = await newer.bindServer(server("mac-a", "server-1"));
    await newer.close();

    // This build knows only version 1; the database remembers how to undo 2.
    const older = await harness.open();
    expect(await harness.driver!.get("PRAGMA user_version")).toEqual({ user_version: LATEST });
    const columns = await harness.driver!.all<{ name: string }>("PRAGMA table_info(threads)");
    expect(columns.map((column) => column.name)).not.toContain("pinned");
    expect(await older.currentNamespace(PHONE, "mac-a")).toEqual(ns);
    await older.close();
  });

  it("leaves the previous version intact when a step fails half way", async () => {
    const storage = await harness.open();
    await storage.close();
    const broken: Migration = {
      version: LATEST + 1,
      name: "broken",
      up: "ALTER TABLE threads ADD COLUMN pinned INTEGER; CREATE TABLE threads (x)",
      down: "",
    };
    const driver = new NodeSqliteDriver(harness.databasePath);
    await expect(migrate(driver, [...MIGRATIONS, broken])).rejects.toThrow(/already exists/);
    expect(await driver.get("PRAGMA user_version")).toEqual({ user_version: LATEST });
    const columns = await driver.all<{ name: string }>("PRAGMA table_info(threads)");
    expect(columns.map((column) => column.name)).not.toContain("pinned");

    // An interrupted first migration leaves an empty, migratable database.
    const fresh = new TestStorage();
    const first = new NodeSqliteDriver(fresh.databasePath);
    first.failAfter(5);
    await expect(migrate(first)).rejects.toBeInstanceOf(InjectedFailure);
    expect(await tables(first)).toEqual(["schema_migrations"]);
    expect(await migrate(first)).toEqual({ from: 0, to: LATEST });
    await first.close();
    fresh.dispose();
    await driver.close();
  });

  it("refuses a database whose recorded step differs from this build's", async () => {
    const driver = new NodeSqliteDriver(harness.databasePath);
    await migrate(driver);
    await driver.run("UPDATE schema_migrations SET name = 'something else' WHERE version = 1");
    await expect(migrate(driver)).rejects.toBeInstanceOf(SchemaError);
    await driver.close();
  });

  it("checks admitted operations and undoes the baseline with its down script", async () => {
    const driver = new NodeSqliteDriver(harness.databasePath);
    await migrate(driver);
    await driver.run(
      `INSERT INTO namespaces (app_identity, instance_id, server_id, created_ms)
       VALUES ('phone', 'mac', 'srv', 1)`,
    );
    await driver.run(
      `INSERT INTO operations (command_id, ns, kind, target, state, created_ms, updated_ms)
       VALUES ('c1', 1, 'threads.archive', '{"thread_id":"t1"}', 'unresolved', 1, 1)`,
    );
    expect(
      await driver.get(
        "SELECT kind, operation, expected, owner FROM operations WHERE command_id = 'c1'",
      ),
    ).toEqual({ kind: "threads.archive", operation: null, expected: null, owner: null });
    await expect(
      driver.run("UPDATE operations SET expected = 'not a cursor' WHERE command_id = 'c1'"),
    ).rejects.toThrow(/CHECK/);

    expect(await migrate(driver, [])).toEqual({ from: LATEST, to: 0 });
    expect(await tables(driver)).toEqual(["schema_migrations"]);
    expect(await driver.all("SELECT name FROM sqlite_master WHERE type = 'index'")).toEqual([]);
    expect(await driver.get("PRAGMA user_version")).toEqual({ user_version: 0 });
    await driver.close();
  });
});
