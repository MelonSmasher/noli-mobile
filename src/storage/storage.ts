import type { CommandId, UiCommand } from "@melonsmasher/noli-contracts";

import {
  AttachmentStore,
  deleteNamespaceAttachments,
  deleteUnreferencedDrafts,
  removeFiles,
} from "./attachments";
import { CacheStore, deleteReadModels } from "./cache-store";
import { serialQueue, type NamespaceHandle, type StorageContext } from "./context";
import {
  abandonHeldSends,
  DraftStore,
  heldCall,
  holdSend,
  type DraftContent,
  type DraftKey,
  type HeldCall,
} from "./drafts";
import type { FileStore } from "./files";
import { DEFAULT_LIMITS, type StorageLimits } from "./limits";
import { migrate, type Migration, MIGRATIONS } from "./migrations";
import { abandonIntents, insertIntent, OperationJournal, type AdmittedIntent } from "./operations";
import { ProjectIconStore } from "./project-icons";
import { SnapshotStore } from "./snapshots";
import type { SqlDriver, SqlExecutor } from "./sql";

/** Who a server is, from its descriptor and the phone's mesh state. */
export interface ServerIdentity {
  /** This phone's mesh identity (its own instance id). */
  readonly appIdentity: string;
  /** The server's mesh instance id (its key fingerprint; the client's machine id). */
  readonly instanceId: string;
  /** `ServerDescriptor.server_id`: the server's state; journal positions belong to it. */
  readonly serverId: string;
  /** Display name only; never part of the identity. */
  readonly label?: string | null;
}

export type RetiredReason = "server_reset" | "identity_changed" | "forgotten";

export interface CachedServer {
  readonly handle: NamespaceHandle;
  readonly label: string | null;
  /** When live inbox data last reached the cache; `null` if none is cached. */
  readonly shellSavedMs: number | null;
}

export type DraftPolicy = "keep" | "delete";

/**
 * What the protected cache holds now (Settings → Storage).
 * Sizes are what SQLite and the attachment rows record: the database file's
 * pages, and each file's content length before sealing. The write-ahead log,
 * the seal's per-file overhead and filesystem blocks aren't counted.
 */
export interface CacheUsage {
  /** The database file: every page, including free ones (`page_count * page_size`). */
  readonly databaseBytes: number;
  /** Machines with a current cache on this phone. */
  readonly servers: number;
  /** Conversations kept for offline reading, and their stored size. */
  readonly threads: { readonly count: number; readonly bytes: number };
  /** Threads listed in the cached inboxes. */
  readonly listedThreads: number;
  /** Server snapshots (server info, preferences, the connection log, …) and their size. */
  readonly snapshots: { readonly count: number; readonly bytes: number };
  /** Project icons kept for badges, and their size. */
  readonly projectIcons: { readonly count: number; readonly bytes: number };
  /** Attachment files kept: downloaded ones (cache) and ones written for drafts or sends. */
  readonly downloads: { readonly count: number; readonly bytes: number };
  readonly draftFiles: { readonly count: number; readonly bytes: number };
  /** Saved composer drafts. */
  readonly drafts: number;
}

export interface OpenOptions {
  readonly driver: SqlDriver;
  readonly files: FileStore;
  readonly limits?: Partial<StorageLimits>;
  readonly now?: () => number;
  /** Schema steps; tests pass a longer list to exercise upgrades and rollbacks. */
  readonly migrations?: readonly Migration[];
}

interface NamespaceRow {
  id: number;
  app_identity: string;
  instance_id: string;
  server_id: string;
  label: string | null;
  generation: number;
  retired_ms: number | null;
}

function handleOf(row: NamespaceRow): NamespaceHandle {
  return {
    id: row.id,
    generation: row.generation,
    appIdentity: row.app_identity,
    instanceId: row.instance_id,
    serverId: row.server_id,
  };
}

const NAMESPACE_COLUMNS = "id, app_identity, instance_id, server_id, label, generation, retired_ms";

/**
 * The phone's local store: read-model caches, drafts and attachments, and
 * the operation journal, in one SQLite database plus one file directory.
 * Everything here is a copy or an intent; remote data is never deleted
 * through it.
 */
export class Storage {
  readonly cache: CacheStore;
  readonly drafts: DraftStore;
  readonly attachments: AttachmentStore;
  readonly operations: OperationJournal;
  readonly snapshots: SnapshotStore;
  readonly projectIcons: ProjectIconStore;

  private constructor(private readonly ctx: StorageContext) {
    this.cache = new CacheStore(ctx);
    this.drafts = new DraftStore(ctx);
    this.attachments = new AttachmentStore(ctx);
    this.operations = new OperationJournal(ctx);
    this.snapshots = new SnapshotStore(ctx);
    this.projectIcons = new ProjectIconStore(ctx);
  }

  /**
   * Migrates the schema, turns intents a previous process left pending into
   * unresolved ones, prunes old resolved intents and removes files an
   * interrupted write or delete left behind.
   */
  static async open(options: OpenOptions): Promise<Storage> {
    const now = options.now ?? Date.now;
    await migrate(options.driver, options.migrations ?? MIGRATIONS, now);
    const storage = new Storage({
      driver: options.driver,
      files: options.files,
      limits: { ...DEFAULT_LIMITS, ...options.limits },
      now,
      serial: serialQueue(),
    });
    await storage.operations.recoverAfterRestart();
    await storage.operations.prune();
    await storage.attachments.reconcile();
    return storage;
  }

  close(): Promise<void> {
    return this.ctx.serial(() => this.ctx.driver.close());
  }

  /**
   * The namespace for a connected server. A different `serverId` for the
   * same instance (the server was reset) or another app identity (the phone
   * re-enrolled) retires the old namespace: its read models and positions
   * go, its unresolved intents become uncertain and its drafts are kept
   * (`drafts.listRetained`). The label is display data and never splits or
   * merges namespaces.
   */
  bindServer(identity: ServerIdentity): Promise<NamespaceHandle> {
    return this.ctx.serial(async () => {
      // Filled inside the transaction; used only once it has committed.
      const retired: number[] = [];
      const files: string[] = [];
      const handle = await this.ctx.driver.transaction(async (tx) => {
        const now = this.ctx.now();
        const others = await tx.all<{ id: number }>(
          "SELECT id FROM namespaces WHERE app_identity <> ? AND retired_ms IS NULL",
          [identity.appIdentity],
        );
        for (const { id } of others) {
          files.push(...(await this.retire(tx, id, "identity_changed", now)));
          retired.push(id);
        }
        const current = await tx.get<NamespaceRow>(
          `SELECT ${NAMESPACE_COLUMNS} FROM namespaces
           WHERE app_identity = ? AND instance_id = ? AND retired_ms IS NULL`,
          [identity.appIdentity, identity.instanceId],
        );
        const label = identity.label ?? null;
        if (current && current.server_id === identity.serverId) {
          if (current.label !== label) {
            await tx.run("UPDATE namespaces SET label = ? WHERE id = ?", [label, current.id]);
          }
          return handleOf(current);
        }
        if (current) {
          files.push(...(await this.retire(tx, current.id, "server_reset", now)));
          retired.push(current.id);
        }
        const known = await tx.get<NamespaceRow>(
          `SELECT ${NAMESPACE_COLUMNS} FROM namespaces
           WHERE app_identity = ? AND instance_id = ? AND server_id = ?`,
          [identity.appIdentity, identity.instanceId, identity.serverId],
        );
        if (known) {
          // Re-paired with the same server state: its kept drafts come back.
          await tx.run(
            `UPDATE namespaces SET retired_ms = NULL, retired_reason = NULL,
               generation = generation + 1, label = ? WHERE id = ?`,
            [label, known.id],
          );
          return handleOf({ ...known, generation: known.generation + 1 });
        }
        const inserted = await tx.run(
          `INSERT INTO namespaces (app_identity, instance_id, server_id, label, created_ms)
           VALUES (?, ?, ?, ?, ?)`,
          [identity.appIdentity, identity.instanceId, identity.serverId, label, now],
        );
        return {
          id: inserted.lastInsertRowId,
          generation: 1,
          appIdentity: identity.appIdentity,
          instanceId: identity.instanceId,
          serverId: identity.serverId,
        };
      });
      for (const id of retired) this.cache.forgetWritten(id);
      await removeFiles(this.ctx, files);
      return handle;
    });
  }

  /** The current namespace of a paired server, for reading its cache while it is offline. */
  currentNamespace(appIdentity: string, instanceId: string): Promise<NamespaceHandle | null> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<NamespaceRow>(
        `SELECT ${NAMESPACE_COLUMNS} FROM namespaces
         WHERE app_identity = ? AND instance_id = ? AND retired_ms IS NULL`,
        [appIdentity, instanceId],
      );
      return row && handleOf(row);
    });
  }

  /** Every current namespace of this app identity, with what the cache holds for it. */
  listServers(appIdentity: string): Promise<CachedServer[]> {
    return this.ctx.serial(async () => {
      const rows = await this.ctx.driver.all<NamespaceRow & { saved_ms: number | null }>(
        `SELECT n.id, n.app_identity, n.instance_id, n.server_id, n.label, n.generation,
                n.retired_ms, s.saved_ms
         FROM namespaces n LEFT JOIN shells s ON s.ns = n.id
         WHERE n.app_identity = ? AND n.retired_ms IS NULL ORDER BY n.id`,
        [appIdentity],
      );
      return rows.map((row) => ({
        handle: handleOf(row),
        label: row.label,
        shellSavedMs: row.saved_ms,
      }));
    });
  }

  /**
   * Records the intent of a send and moves its content out of the draft, in
   * one transaction: when the intent resolves, success drops the content and
   * any other outcome restores it into the draft with the reason. Dispatch
   * only after this resolves. `call` (the exact call without images) stays
   * with the held content so an explicit retry sends the same call.
   */
  beginSend(
    ns: NamespaceHandle,
    key: DraftKey,
    commandId: CommandId,
    command: UiCommand,
    content: DraftContent,
    admitted: AdmittedIntent | null = null,
    call: string | null = null,
  ): Promise<void> {
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        const now = this.ctx.now();
        await insertIntent(tx, ns, commandId, command, now, admitted);
        return holdSend(tx, ns.id, commandId, key, content, now, call);
      });
      await removeFiles(this.ctx, removed);
    });
  }

  /** The call a send of `commandId` was held with (`beginSend`), or null. */
  heldCall(commandId: CommandId): Promise<HeldCall | null> {
    return this.ctx.serial(() => heldCall(this.ctx.driver, commandId));
  }

  /**
   * Removes a server from this phone's cache. Read models, cached files and
   * intents go; drafts go too unless kept, in which case the namespace stays
   * retired until the same server is paired again. The server and its
   * threads are untouched.
   */
  forgetServer(appIdentity: string, instanceId: string, drafts: DraftPolicy): Promise<void> {
    return this.ctx.serial(async () => {
      const ids: number[] = [];
      const files = await this.ctx.driver.transaction(async (tx) => {
        const rows = await tx.all<{ id: number }>(
          "SELECT id FROM namespaces WHERE app_identity = ? AND instance_id = ?",
          [appIdentity, instanceId],
        );
        const doomed: string[] = [];
        const now = this.ctx.now();
        for (const { id } of rows) {
          ids.push(id);
          doomed.push(...(await deleteNamespaceAttachments(tx, id, drafts === "keep")));
          if (drafts === "delete") {
            await tx.run("DELETE FROM namespaces WHERE id = ?", [id]);
            continue;
          }
          await deleteReadModels(tx, id);
          // Open sends lose their journal records: keep their text and files
          // as recovered sends before the records go.
          await abandonHeldSends(tx, id, now);
          await tx.run("DELETE FROM operations WHERE ns = ?", [id]);
          await tx.run(
            `UPDATE namespaces SET generation = generation + 1,
               retired_ms = coalesce(retired_ms, ?),
               retired_reason = coalesce(retired_reason, 'forgotten') WHERE id = ?`,
            [now, id],
          );
        }
        return doomed;
      });
      for (const id of ids) this.cache.forgetWritten(id);
      await removeFiles(this.ctx, files);
    });
  }

  /** What the cache holds now; read in one serial step so the figures agree. */
  usage(): Promise<CacheUsage> {
    return this.ctx.serial(async () => {
      const db = this.ctx.driver;
      const number = async (sql: string) =>
        Number((await db.get<{ n: number | null }>(sql))?.n ?? 0);
      const pair = async (sql: string) => {
        const row = await db.get<{ count: number; bytes: number | null }>(sql);
        return { count: Number(row?.count ?? 0), bytes: Number(row?.bytes ?? 0) };
      };
      const pageCount = Number(
        (await db.get<{ page_count: number }>("PRAGMA page_count"))?.page_count ?? 0,
      );
      const pageSize = Number(
        (await db.get<{ page_size: number }>("PRAGMA page_size"))?.page_size ?? 0,
      );
      const kept = "state IN ('draft', 'sent', 'cached')";
      return {
        databaseBytes: pageCount * pageSize,
        servers: await number("SELECT COUNT(*) AS n FROM namespaces WHERE retired_ms IS NULL"),
        threads: await pair("SELECT COUNT(*) AS count, SUM(bytes) AS bytes FROM threads"),
        listedThreads: await number("SELECT COUNT(*) AS n FROM shell_rows WHERE kind = 'thread'"),
        snapshots: await pair("SELECT COUNT(*) AS count, SUM(bytes) AS bytes FROM snapshots"),
        projectIcons: await pair(
          "SELECT COUNT(*) AS count, SUM(bytes) AS bytes FROM project_icons WHERE asset IS NOT NULL",
        ),
        downloads: await pair(
          `SELECT COUNT(*) AS count, SUM(bytes) AS bytes FROM attachments
           WHERE origin = 'download' AND ${kept}`,
        ),
        draftFiles: await pair(
          `SELECT COUNT(*) AS count, SUM(bytes) AS bytes FROM attachments
           WHERE origin = 'draft' AND ${kept}`,
        ),
        drafts: await number("SELECT COUNT(*) AS n FROM drafts"),
      };
    });
  }

  /**
   * Clear cache: drops every cached read model, position and cached or sent
   * file, and resolved intents. Unresolved intents stay (their outcome still
   * matters); drafts stay unless `drafts` is `delete`. Rejects only if the
   * transaction did not commit (nothing removed); once committed it reports
   * the files whose rows went but which couldn't be removed.
   */
  clearCache(drafts: DraftPolicy): Promise<{ readonly filesLeft: number }> {
    return this.ctx.serial(async () => {
      const files = await this.ctx.driver.transaction(async (tx) => {
        await tx.run("DELETE FROM shells");
        await tx.run("DELETE FROM threads");
        await tx.run("DELETE FROM child_rosters");
        await tx.run("DELETE FROM child_histories");
        await tx.run("DELETE FROM snapshots");
        await tx.run("DELETE FROM project_icons");
        // Resolved intents go, except those a kept draft owns (they say
        // what its create or send became until the user dismisses them).
        await tx.run(
          `DELETE FROM operations WHERE state IN ('succeeded', 'failed')
           AND (owner IS NULL OR ? = 'delete')`,
          [drafts],
        );
        if (drafts === "delete") {
          await tx.run("DELETE FROM drafts");
          await tx.run("DELETE FROM draft_sends WHERE recovery IS NOT NULL");
          // Open intents stay for their receipts, but belong to no draft: a
          // new draft with the same key must not take over their create.
          await tx.run("UPDATE operations SET owner = NULL WHERE owner IS NOT NULL");
        }
        const doomed = await deleteNamespaceAttachments(tx, null, true);
        if (drafts === "delete") doomed.push(...(await deleteUnreferencedDrafts(tx)));
        await tx.run("UPDATE namespaces SET generation = generation + 1");
        return doomed;
      });
      this.cache.forgetWritten();
      return { filesLeft: await removeFiles(this.ctx, files) };
    });
  }

  private async retire(
    tx: SqlExecutor,
    nsId: number,
    reason: "server_reset" | "identity_changed",
    now: number,
  ): Promise<string[]> {
    await deleteReadModels(tx, nsId);
    await abandonIntents(tx, nsId, reason, now);
    await tx.run(
      `UPDATE namespaces SET retired_ms = ?, retired_reason = ?, generation = generation + 1
       WHERE id = ?`,
      [now, reason, nsId],
    );
    return deleteNamespaceAttachments(tx, nsId, true);
  }
}
