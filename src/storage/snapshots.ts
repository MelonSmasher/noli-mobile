import {
  CURRENT_NAMESPACE,
  currentParams,
  isCurrent,
  type NamespaceHandle,
  type StorageContext,
} from "./context";
import { utf8Length } from "./limits";

/*
 * Last-known latest-state values per server (server info, usage pages),
 * shown dated while the server is offline. A snapshot is a read model like
 * the inbox: it belongs to one namespace generation, goes with Clear cache,
 * and a reset server (new namespace) starts empty.
 */

/** Bounds of one server's snapshots: one value, and how many keys before LRU eviction. */
export const SNAPSHOT_BYTES = 256 * 1024;
export const SNAPSHOT_KEYS = 64;

export class SnapshotTooLargeError extends Error {
  override readonly name = "SnapshotTooLargeError";
}

export interface StoredSnapshot<T = unknown> {
  readonly value: T;
  readonly savedMs: number;
}

export class SnapshotStore {
  constructor(private readonly ctx: StorageContext) {}

  get<T = unknown>(ns: NamespaceHandle, key: string): Promise<StoredSnapshot<T> | null> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<{ body: string; saved_ms: number }>(
        `SELECT s.body, s.saved_ms FROM snapshots s ${CURRENT_NAMESPACE}
         WHERE s.ns = n.id AND s.key = ?`,
        [...currentParams(ns), key],
      );
      if (!row) return null;
      await this.ctx.driver.run("UPDATE snapshots SET accessed_ms = ? WHERE ns = ? AND key = ?", [
        this.ctx.now(),
        ns.id,
        key,
      ]);
      return { value: JSON.parse(row.body) as T, savedMs: row.saved_ms };
    });
  }

  /**
   * Saves `value` (JSON) under `key`; the least recently used keys beyond
   * `SNAPSHOT_KEYS` go. A stale handle writes nothing (returns false).
   */
  put(ns: NamespaceHandle, key: string, value: unknown): Promise<boolean> {
    const body = JSON.stringify(value);
    const bytes = utf8Length(body);
    if (bytes > SNAPSHOT_BYTES) {
      return Promise.reject(
        new SnapshotTooLargeError(
          `A snapshot holds ${SNAPSHOT_BYTES} bytes; this one has ${bytes}.`,
        ),
      );
    }
    return this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        if (!(await isCurrent(tx, ns))) return false;
        const now = this.ctx.now();
        await tx.run(
          `INSERT INTO snapshots (ns, key, body, bytes, saved_ms, accessed_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (ns, key) DO UPDATE SET body = excluded.body, bytes = excluded.bytes,
             saved_ms = excluded.saved_ms, accessed_ms = excluded.accessed_ms`,
          [ns.id, key, body, bytes, now, now],
        );
        await tx.run(
          `DELETE FROM snapshots WHERE ns = ? AND key NOT IN (
             SELECT key FROM snapshots WHERE ns = ? ORDER BY accessed_ms DESC, key LIMIT ?)`,
          [ns.id, ns.id, SNAPSHOT_KEYS],
        );
        return true;
      }),
    );
  }
}
