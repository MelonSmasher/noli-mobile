import type { FileStore } from "./files";
import type { StorageLimits } from "./limits";
import type { SqlDriver, SqlExecutor } from "./sql";

/** What every storage facet shares: one connection, one file store, one queue. */
export interface StorageContext {
  readonly driver: SqlDriver;
  readonly files: FileStore;
  readonly limits: StorageLimits;
  readonly now: () => number;
  /**
   * Runs storage operations one at a time, in call order. A cache is a
   * single-writer store: serializing keeps every check-then-write inside one
   * operation consistent without relying on driver isolation.
   */
  serial<T>(task: () => Promise<T>): Promise<T>;
}

export function serialQueue(): StorageContext["serial"] {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = tail.then(task, task);
    tail = result.catch(() => undefined);
    return result;
  };
}

/**
 * One server state as seen by one app identity. `generation` changes when
 * the namespace is cleared, forgotten or retired; writes made with an older
 * handle are dropped, so a late write can't resurrect removed data
 * (desktop's per-machine version guard).
 */
export interface NamespaceHandle {
  readonly id: number;
  readonly generation: number;
  readonly appIdentity: string;
  readonly instanceId: string;
  readonly serverId: string;
}

export class StaleNamespaceError extends Error {
  override readonly name = "StaleNamespaceError";
  constructor(handle: NamespaceHandle) {
    super(
      `Namespace ${handle.id} (generation ${handle.generation}) was cleared, forgotten or replaced.`,
    );
  }
}

/**
 * Join condition for reads through a handle: the namespace must still be the
 * live one the handle names, by id, generation and identity. Parameters:
 * `currentParams(handle)`.
 */
export const CURRENT_NAMESPACE =
  "JOIN namespaces n ON n.id = ? AND n.generation = ? AND n.app_identity = ?" +
  " AND n.instance_id = ? AND n.server_id = ? AND n.retired_ms IS NULL";

export function currentParams(handle: NamespaceHandle): [number, number, string, string, string] {
  return [handle.id, handle.generation, handle.appIdentity, handle.instanceId, handle.serverId];
}

/** Whether `handle` still names the live, current namespace. */
export async function isCurrent(tx: SqlExecutor, handle: NamespaceHandle): Promise<boolean> {
  const row = await tx.get<{ live: number }>(
    `SELECT 1 AS live FROM (SELECT 1) ${CURRENT_NAMESPACE}`,
    currentParams(handle),
  );
  return row !== null;
}

/**
 * Whether the namespace still exists and is not retired, whatever its
 * generation: drafts, attachments and intents belong to the server, not to a
 * cache generation, so clearing the cache does not invalidate them. The
 * identity is checked too, so a handle can never reach another server's rows.
 */
export async function isLive(tx: SqlExecutor, handle: NamespaceHandle): Promise<boolean> {
  const row = await tx.get<{ live: number }>(
    `SELECT 1 AS live FROM namespaces WHERE id = ? AND app_identity = ? AND instance_id = ?
     AND server_id = ? AND retired_ms IS NULL`,
    [handle.id, handle.appIdentity, handle.instanceId, handle.serverId],
  );
  return row !== null;
}
