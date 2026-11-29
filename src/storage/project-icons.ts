import {
  CURRENT_NAMESPACE,
  currentParams,
  isCurrent,
  type NamespaceHandle,
  type StorageContext,
} from "./context";
import { utf8Length } from "./limits";

/*
 * Project icons, as each project's own machine last
 * answered `projects.icon`: an asset (generated PNG variants), or null when
 * the checkout has none. Desktop's checkout records, read-only: the phone
 * never writes a machine's icon cache. A row is a read model of its
 * namespace (cleared with the cache, dropped with the server), bounded by
 * count and bytes (oldest observation first), and pruned when its project
 * leaves the machine's inbox.
 */

/** Desktop's bound on checkout records (project-icon-cache.ts MAX_ENTRIES). */
export const PROJECT_ICON_ROWS = 512;
/** Every stored asset together; a generated asset is tens of KiB. */
export const PROJECT_ICON_BYTES = 32 * 1024 * 1024;
/** Checkouts one `load` reads at most (the size of its `IN (...)` list). */
export const PROJECT_ICON_BATCH = 64;
/** One asset: eight variants and the default, 128 000 characters each at most. */
export const PROJECT_ICON_ASSET_BYTES = 2 * 1024 * 1024;

export class ProjectIconTooLargeError extends Error {
  override readonly name = "ProjectIconTooLargeError";
}

/** One checkout's last observation. `asset` is the parsed JSON, unvalidated. */
export interface StoredProjectIcon {
  /** The checkout the observation is for; a project id that moves checkout is a new one. */
  readonly path: string;
  readonly repositoryKey: string | null;
  /** The machine's answer: null is an authoritative "no icon". */
  readonly asset: unknown;
  readonly checkedMs: number;
}

/** A repository's fallback icon and the checkout it comes from. */
export interface SharedProjectIcon extends StoredProjectIcon {
  readonly machineId: string;
  readonly projectId: string;
}

export interface ProjectIconWrite {
  readonly path: string;
  readonly repositoryKey: string | null;
  readonly sourceHash: string | null;
  readonly asset: unknown;
}

interface Row {
  path: string;
  repository_key: string | null;
  asset: string | null;
  checked_ms: number;
}

export class ProjectIconStore {
  constructor(private readonly ctx: StorageContext) {}

  /**
   * The observations of up to PROJECT_ICON_BATCH checkouts in one query, by
   * project id; missing (or no longer parsing) ones are absent.
   */
  load(
    ns: NamespaceHandle,
    projectIds: readonly string[],
  ): Promise<Map<string, StoredProjectIcon>> {
    if (projectIds.length > PROJECT_ICON_BATCH) {
      return Promise.reject(
        new RangeError(
          `One read takes ${PROJECT_ICON_BATCH} projects; this one has ${projectIds.length}.`,
        ),
      );
    }
    return this.ctx.serial(async () => {
      const icons = new Map<string, StoredProjectIcon>();
      if (projectIds.length === 0) return icons;
      const rows = await this.ctx.driver.all<Row & { project_id: string }>(
        `SELECT i.project_id, i.path, i.repository_key, i.asset, i.checked_ms
         FROM project_icons i ${CURRENT_NAMESPACE}
         WHERE i.ns = n.id AND i.project_id IN (${projectIds.map(() => "?").join(", ")})`,
        [...currentParams(ns), ...projectIds],
      );
      for (const row of rows) {
        const icon = stored(row);
        if (icon) icons.set(row.project_id, icon);
      }
      return icons;
    });
  }

  /**
   * The newest icon `accept` takes among the checkouts of `repositoryKey`,
   * on any current server of this phone (desktop's fleet fallback for the
   * same repository), with the checkout that supplies it. Candidates are
   * read one at a time, newest first, so corrupt or rejected rows are
   * skipped without loading every asset.
   */
  shared(
    ns: NamespaceHandle,
    repositoryKey: string,
    accept: (asset: unknown) => boolean,
  ): Promise<SharedProjectIcon | null> {
    return this.ctx.serial(async () => {
      const candidates = await this.ctx.driver.all<{
        ns: number;
        project_id: string;
        instance_id: string;
      }>(
        `SELECT i.ns, i.project_id, n.instance_id FROM project_icons i
         JOIN namespaces n ON n.id = i.ns AND n.retired_ms IS NULL AND n.app_identity = ?
         WHERE i.repository_key = ? AND i.asset IS NOT NULL
         ORDER BY i.checked_ms DESC, i.ns, i.project_id`,
        [ns.appIdentity, repositoryKey],
      );
      for (const candidate of candidates) {
        const row = await this.ctx.driver.get<Row>(
          `SELECT path, repository_key, asset, checked_ms FROM project_icons
           WHERE ns = ? AND project_id = ?`,
          [candidate.ns, candidate.project_id],
        );
        const icon = row ? stored(row) : null;
        if (icon && icon.asset !== null && accept(icon.asset)) {
          return { ...icon, machineId: candidate.instance_id, projectId: candidate.project_id };
        }
      }
      return null;
    });
  }

  /**
   * Saves one checkout's observation; beyond the row or byte bound the
   * oldest observations go. A stale handle writes nothing (returns false).
   */
  put(ns: NamespaceHandle, projectId: string, write: ProjectIconWrite): Promise<boolean> {
    const body = write.asset === null ? null : JSON.stringify(write.asset);
    const bytes = body === null ? 0 : utf8Length(body);
    if (bytes > PROJECT_ICON_ASSET_BYTES) {
      return Promise.reject(
        new ProjectIconTooLargeError(
          `A project icon holds ${PROJECT_ICON_ASSET_BYTES} bytes; this one has ${bytes}.`,
        ),
      );
    }
    return this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        if (!(await isCurrent(tx, ns))) return false;
        await tx.run(
          `INSERT INTO project_icons
             (ns, project_id, path, repository_key, source_hash, asset, bytes, checked_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (ns, project_id) DO UPDATE SET path = excluded.path,
             repository_key = excluded.repository_key, source_hash = excluded.source_hash,
             asset = excluded.asset, bytes = excluded.bytes, checked_ms = excluded.checked_ms`,
          [
            ns.id,
            projectId,
            write.path,
            write.repositoryKey,
            write.sourceHash,
            body,
            bytes,
            this.ctx.now(),
          ],
        );
        // Newest first: keep rows while both bounds hold, drop the rest.
        await tx.run(
          `DELETE FROM project_icons WHERE rowid IN (
             SELECT rowid FROM (
               SELECT rowid, ROW_NUMBER() OVER w AS n, SUM(bytes) OVER w AS total
               FROM project_icons
               WINDOW w AS (ORDER BY checked_ms DESC, ns DESC, project_id
                            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
             ) WHERE n > ? OR total > ?)`,
          [PROJECT_ICON_ROWS, PROJECT_ICON_BYTES],
        );
        return true;
      }),
    );
  }

  /** Drops the observations of projects the machine no longer lists; returns how many. */
  prune(ns: NamespaceHandle, projectIds: readonly string[]): Promise<number> {
    return this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        if (!(await isCurrent(tx, ns))) return 0;
        const rows = await tx.all<{ project_id: string }>(
          "SELECT project_id FROM project_icons WHERE ns = ?",
          [ns.id],
        );
        const keep = new Set(projectIds);
        let removed = 0;
        for (const { project_id } of rows) {
          if (keep.has(project_id)) continue;
          await tx.run("DELETE FROM project_icons WHERE ns = ? AND project_id = ?", [
            ns.id,
            project_id,
          ]);
          removed++;
        }
        return removed;
      }),
    );
  }
}

/** A row whose asset no longer parses is as good as none: the machine is asked again. */
function stored(row: Row): StoredProjectIcon | null {
  let asset: unknown = null;
  if (row.asset !== null) {
    try {
      asset = JSON.parse(row.asset) as unknown;
    } catch {
      return null;
    }
  }
  return { path: row.path, repositoryKey: row.repository_key, asset, checkedMs: row.checked_ms };
}
