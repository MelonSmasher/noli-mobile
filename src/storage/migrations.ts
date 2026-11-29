import { positionCheck } from "./position";
import type { SqlDriver } from "./sql";

/**
 * One schema step. `down` undoes `up` exactly and is stored in the database
 * when `up` is applied, so an older build opening a newer database (a
 * development or preview build installed over a newer one) can roll back
 * steps it has never seen.
 */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly up: string;
  readonly down: string;
}

export class SchemaError extends Error {
  override readonly name = "SchemaError";
}

/*
 * Identity: a namespace is one server state as seen by one app identity
 * (app identity + server instance id + server id). Every cached object
 * belongs to one namespace, so equal object ids on two servers never meet,
 * and a server reset (new server id) or a re-enrolled phone (new app
 * identity) starts a new namespace whatever the machine is called. Ids are
 * AUTOINCREMENT, never reused: a handle of a deleted namespace can't name a
 * later one.
 *
 * Stream positions live in the row of the read model they describe
 * (`shells.position`, `threads.position`): a read model and its cursor are
 * written and deleted together, so a cursor is never ahead of its items.
 *
 * The operation journal has no column for a command's content: only its
 * kind, the identifiers of its target and what became of it. The content
 * of a send lives in `draft_sends` (the user's own draft, moved there while
 * the send is open and kept as a recovered send if it did not go through);
 * it outlives its journal record (`ON DELETE SET NULL`).
 *
 * - `operations.operation`: the facade's admitted `Operation`, so a
 *   relaunched app asks the same server about the same command
 *   (`operation_status`) and an explicit retry dispatches the identical
 *   operation. It holds identifiers only (command id, machine, server,
 *   command name, target kind and id); the CHECK keeps it small.
 * - `operations.expected`: the target revision the call carried. A retry
 *   must send the exact call; a revision is a journal cursor, not content.
 * - `operations.owner`: the draft key (its key columns as JSON: identifiers
 *   only) an operation was made for: a new-thread draft's `threads.create`, a
 *   draft's send. A composer finds what its draft has in flight after a
 *   remount or a restart, before it allows another create or send. Owned
 *   records stay until dismissed.
 * - `draft_sends.call`: a send's exact call without its images (they are
 *   rebuilt from the held attachment files), so an explicit retry of an
 *   uncertain send dispatches the identical call. It lives with the held
 *   draft text, never in the journal, and goes with the held send.
 *
 * `snapshots` are last-known latest-state values per server (server info,
 * usage pages) shown dated while the server is offline, and `project_icons`
 * each checkout's last `projects.icon` answer (an asset or an authoritative
 * null) so badges show offline and on a cold start (bounded by
 * ProjectIconStore). Both are read models: cleared with the cache, dropped
 * with their namespace.
 *
 * `share_imports` records shares applied to a draft. A share waits in the
 * app's share inbox until the user picks where it goes; its id is recorded
 * here in the same transaction that writes the draft, so a share whose inbox
 * copy outlived a crash is recognised and never added twice. Not namespaced:
 * a share is the phone's, not a server's.
 */
const BASELINE_UP = `
CREATE TABLE namespaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_identity TEXT NOT NULL CHECK (length(app_identity) BETWEEN 1 AND 256),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 256),
  server_id TEXT NOT NULL CHECK (length(server_id) BETWEEN 1 AND 256),
  label TEXT,
  generation INTEGER NOT NULL DEFAULT 1,
  created_ms INTEGER NOT NULL,
  retired_ms INTEGER,
  retired_reason TEXT CHECK (retired_reason IN ('server_reset', 'identity_changed', 'forgotten')),
  CHECK ((retired_ms IS NULL) = (retired_reason IS NULL)),
  UNIQUE (app_identity, instance_id, server_id)
) STRICT;
CREATE UNIQUE INDEX namespaces_current ON namespaces (app_identity, instance_id)
  WHERE retired_ms IS NULL;

CREATE TABLE shells (
  ns INTEGER PRIMARY KEY REFERENCES namespaces (id) ON DELETE CASCADE,
  position TEXT NOT NULL CHECK ${positionCheck("position")},
  saved_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE shell_rows (
  ns INTEGER NOT NULL REFERENCES shells (ns) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'thread')),
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (ns, kind, id)
) STRICT;

CREATE TABLE threads (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  position TEXT NOT NULL CHECK ${positionCheck("position")},
  before TEXT,
  incomplete INTEGER NOT NULL CHECK (incomplete IN (0, 1)),
  queued TEXT,
  item_index TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  saved_ms INTEGER NOT NULL,
  accessed_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, thread_id)
) STRICT;
CREATE TABLE thread_items (
  ns INTEGER NOT NULL,
  thread_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (ns, thread_id, item_id),
  FOREIGN KEY (ns, thread_id) REFERENCES threads (ns, thread_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE child_rosters (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  accessed_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, thread_id, binding_id)
) STRICT;
CREATE TABLE child_histories (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  accessed_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, thread_id, binding_id, child_id)
) STRICT;

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  origin TEXT NOT NULL CHECK (origin IN ('draft', 'download')),
  state TEXT NOT NULL CHECK (state IN ('writing', 'draft', 'sent', 'cached', 'evicted')),
  remote_id TEXT,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  created_ms INTEGER NOT NULL,
  accessed_ms INTEGER NOT NULL,
  CHECK ((origin = 'download') = (remote_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX attachments_download ON attachments (ns, remote_id)
  WHERE origin = 'download' AND state <> 'evicted';

CREATE TABLE drafts (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('thread', 'new_thread')),
  thread_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  text TEXT NOT NULL,
  attachments TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, scope, thread_id, binding_id, child_id, project_id),
  CHECK (
    (scope = 'thread' AND thread_id <> '' AND project_id = '')
    OR (scope = 'new_thread' AND thread_id = '' AND binding_id = '' AND child_id = '')
  )
) STRICT;

CREATE TABLE operations (
  command_id TEXT PRIMARY KEY CHECK (length(command_id) BETWEEN 1 AND 128),
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND kind NOT GLOB 'terminal.*'),
  target TEXT NOT NULL CHECK (length(target) <= 2048),
  state TEXT NOT NULL
    CHECK (state IN ('pending', 'unresolved', 'succeeded', 'failed', 'not_received', 'uncertain')),
  reason TEXT,
  error_code TEXT,
  result_pruned INTEGER NOT NULL DEFAULT 0 CHECK (result_pruned IN (0, 1)),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  operation TEXT CHECK (operation IS NULL OR length(operation) <= 4096),
  expected TEXT CHECK (expected IS NULL OR ${positionCheck("expected")}),
  owner TEXT CHECK (owner IS NULL OR length(owner) <= 2048)
) STRICT;
CREATE INDEX operations_by_namespace ON operations (ns, state);
CREATE INDEX operations_by_owner ON operations (ns, owner) WHERE owner IS NOT NULL;

CREATE TABLE draft_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT UNIQUE REFERENCES operations (command_id) ON DELETE SET NULL,
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('thread', 'new_thread')),
  thread_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  text TEXT NOT NULL,
  attachments TEXT NOT NULL,
  recovery TEXT,
  created_ms INTEGER NOT NULL,
  call TEXT CHECK (call IS NULL OR length(call) <= 8388608)
) STRICT;

CREATE TABLE snapshots (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  saved_ms INTEGER NOT NULL,
  accessed_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, key)
) STRICT;

CREATE TABLE project_icons (
  ns INTEGER NOT NULL REFERENCES namespaces (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 256),
  path TEXT NOT NULL CHECK (length(path) <= 4096),
  repository_key TEXT CHECK (repository_key IS NULL OR length(repository_key) <= 2048),
  source_hash TEXT CHECK (source_hash IS NULL OR length(source_hash) = 64),
  asset TEXT CHECK (asset IS NULL OR length(asset) <= 2097152),
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  checked_ms INTEGER NOT NULL,
  PRIMARY KEY (ns, project_id)
) STRICT;
CREATE INDEX project_icons_by_repository ON project_icons (repository_key)
  WHERE asset IS NOT NULL;

CREATE TABLE share_imports (
  share_id TEXT PRIMARY KEY CHECK (length(share_id) BETWEEN 1 AND 128),
  applied_ms INTEGER NOT NULL
) STRICT;
`;

const BASELINE_DOWN = `
DROP TABLE share_imports;
DROP TABLE project_icons;
DROP TABLE snapshots;
DROP TABLE draft_sends;
DROP TABLE operations;
DROP TABLE drafts;
DROP TABLE attachments;
DROP TABLE child_histories;
DROP TABLE child_rosters;
DROP TABLE thread_items;
DROP TABLE threads;
DROP TABLE shell_rows;
DROP TABLE shells;
DROP TABLE namespaces;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "baseline cache schema", up: BASELINE_UP, down: BASELINE_DOWN },
];

interface AppliedRow {
  version: number;
  name: string;
  down: string;
}

export interface MigrationResult {
  readonly from: number;
  readonly to: number;
}

/**
 * Brings the database to the newest version in `migrations`: applies missing
 * steps, or rolls back steps newer than this build with their recorded `down`.
 * Each step runs in its own transaction with its bookkeeping row, so an
 * interrupted migration leaves the previous version intact.
 */
export async function migrate(
  driver: SqlDriver,
  migrations: readonly Migration[] = MIGRATIONS,
  now: () => number = Date.now,
): Promise<MigrationResult> {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new SchemaError(`Migration ${migration.name} must be version ${index + 1}.`);
    }
  });
  await driver.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_ms INTEGER NOT NULL,
      down TEXT NOT NULL
    ) STRICT`,
  );
  const applied = await driver.all<AppliedRow>(
    "SELECT version, name, down FROM schema_migrations ORDER BY version",
  );
  applied.forEach((row, index) => {
    if (row.version !== index + 1) {
      throw new SchemaError(`The cache schema has a gap before version ${row.version}.`);
    }
    const known = migrations[index];
    if (known && known.name !== row.name) {
      throw new SchemaError(
        `Cache schema version ${row.version} is "${row.name}", but this build defines "${known.name}".`,
      );
    }
  });
  const from = applied.length;
  const target = migrations.length;
  for (let version = from; version > target; version--) {
    const row = applied[version - 1]!;
    await driver.transaction(async (tx) => {
      await tx.exec(row.down);
      await tx.run("DELETE FROM schema_migrations WHERE version = ?", [version]);
      await tx.exec(`PRAGMA user_version = ${version - 1}`);
    });
  }
  for (let version = from + 1; version <= target; version++) {
    const migration = migrations[version - 1]!;
    await driver.transaction(async (tx) => {
      await tx.exec(migration.up);
      await tx.run(
        "INSERT INTO schema_migrations (version, name, applied_ms, down) VALUES (?, ?, ?, ?)",
        [migration.version, migration.name, now(), migration.down],
      );
      await tx.exec(`PRAGMA user_version = ${version}`);
    });
  }
  return { from, to: target };
}
