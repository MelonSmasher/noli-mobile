import { isLive, StaleNamespaceError, type NamespaceHandle, type StorageContext } from "./context";
import type { SqlExecutor } from "./sql";

/*
 * Attachment files in the app-private, no-backup file store, tracked in
 * SQLite: `draft` (referenced by a draft) -> `sent` (its message was
 * accepted; kept as a local copy) -> `evicted` (file deleted). Downloads
 * through `attachments.read` are `cached` and evicted the same way. Drafts'
 * files are never evicted: when the limits are reached with only draft files
 * left, adding fails with `AttachmentLimitError`.
 *
 * A file is written under a temporary name and renamed into place before its
 * row leaves `writing`; files without a live row and `writing` rows are what
 * a crash can leave behind, and `reconcile` removes them at startup.
 */

export type AttachmentState = "writing" | "draft" | "sent" | "cached" | "evicted";

export interface AttachmentMeta {
  readonly name: string;
  readonly mimeType: string;
}

export interface AttachmentRecord extends AttachmentMeta {
  readonly id: number;
  readonly ns: number;
  readonly origin: "draft" | "download";
  readonly state: AttachmentState;
  readonly remoteId: string | null;
  readonly bytes: number;
  readonly createdMs: number;
  readonly accessedMs: number;
}

export class AttachmentLimitError extends Error {
  override readonly name = "AttachmentLimitError";
}

export interface DownloadWriter {
  readonly id: number;
  /** Appends one chunk (`attachments.read` serves at most 256 KiB at a time). */
  append(chunk: Uint8Array): Promise<void>;
  commit(): Promise<AttachmentRecord>;
  abort(): Promise<void>;
}

interface Row {
  id: number;
  ns: number;
  origin: "draft" | "download";
  state: AttachmentState;
  remote_id: string | null;
  name: string;
  mime_type: string;
  bytes: number;
  created_ms: number;
  accessed_ms: number;
}

const COLUMNS = "id, ns, origin, state, remote_id, name, mime_type, bytes, created_ms, accessed_ms";
const LIVE_STATES = "('writing', 'draft', 'sent', 'cached')";

export function fileName(id: number): string {
  return `a${id}`;
}

function record(row: Row): AttachmentRecord {
  return {
    id: row.id,
    ns: row.ns,
    origin: row.origin,
    state: row.state,
    remoteId: row.remote_id,
    name: row.name,
    mimeType: row.mime_type,
    bytes: row.bytes,
    createdMs: row.created_ms,
    accessedMs: row.accessed_ms,
  };
}

export class AttachmentStore {
  constructor(private readonly ctx: StorageContext) {}

  /** Stores a file the user attached to a draft. */
  async addDraftFile(
    ns: NamespaceHandle,
    bytes: Uint8Array,
    meta: AttachmentMeta,
  ): Promise<AttachmentRecord> {
    const id = await this.reserve(ns, "draft", null, bytes.byteLength, meta);
    try {
      await this.ctx.files.write(`${fileName(id)}.part`, bytes);
      await this.ctx.files.rename(`${fileName(id)}.part`, fileName(id));
      return await this.finish(id, "draft", bytes.byteLength);
    } catch (error) {
      await this.discard(id);
      throw error;
    }
  }

  /**
   * Starts caching a download of `size` bytes. A download that is already
   * cached is not fetched again: check `findDownload` first.
   */
  async beginDownload(
    ns: NamespaceHandle,
    remoteId: string,
    size: number,
    meta: AttachmentMeta,
  ): Promise<DownloadWriter> {
    const id = await this.reserve(ns, "download", remoteId, size, meta);
    const part = `${fileName(id)}.part`;
    let written = 0;
    let closed = false;
    await this.ctx.files.write(part, new Uint8Array(0));
    return {
      id,
      append: async (chunk) => {
        if (closed) throw new Error("The download was already committed or aborted.");
        if (written + chunk.byteLength > size) {
          throw new AttachmentLimitError(`Download ${remoteId} is larger than its ${size} bytes.`);
        }
        await this.ctx.files.write(part, chunk, { append: true });
        written += chunk.byteLength;
      },
      commit: async () => {
        if (closed) throw new Error("The download was already committed or aborted.");
        closed = true;
        if (written !== size) {
          // A truncated file must never be found as a complete download.
          await this.discard(id);
          throw new AttachmentLimitError(
            `Download ${remoteId} ended after ${written} of ${size} bytes.`,
          );
        }
        await this.ctx.files.rename(part, fileName(id));
        return this.finish(id, "cached", written);
      },
      abort: async () => {
        if (closed) return;
        closed = true;
        await this.discard(id);
      },
    };
  }

  findDownload(ns: NamespaceHandle, remoteId: string): Promise<AttachmentRecord | null> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<Row>(
        `SELECT ${COLUMNS} FROM attachments
         WHERE ns = ? AND origin = 'download' AND remote_id = ? AND state = 'cached'`,
        [ns.id, remoteId],
      );
      return row && record(row);
    });
  }

  get(id: number): Promise<AttachmentRecord | null> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<Row>(
        `SELECT ${COLUMNS} FROM attachments WHERE id = ?`,
        [id],
      );
      return row && record(row);
    });
  }

  /** The file's bytes, or `null` once evicted. Reading counts as use for eviction. */
  async read(id: number): Promise<Uint8Array | null> {
    const present = await this.ctx.serial(async () => {
      const result = await this.ctx.driver.run(
        "UPDATE attachments SET accessed_ms = ? WHERE id = ? AND state IN ('draft', 'sent', 'cached')",
        [this.ctx.now(), id],
      );
      return result.changes > 0;
    });
    return present ? this.ctx.files.read(fileName(id)) : null;
  }

  /** Live files and their total size. */
  usage(): Promise<{ files: number; bytes: number }> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<{ files: number; bytes: number | null }>(
        `SELECT COUNT(*) AS files, SUM(bytes) AS bytes FROM attachments WHERE state IN ${LIVE_STATES}`,
      );
      return { files: row?.files ?? 0, bytes: row?.bytes ?? 0 };
    });
  }

  /**
   * Removes what an interrupted write or delete left behind: `writing` rows,
   * `evicted` tombstones, draft files no draft references, and files without
   * a live row. A live row whose file is gone becomes `evicted`.
   */
  async reconcile(): Promise<void> {
    const names = new Set(await this.ctx.files.list());
    const remove = await this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        const doomed: string[] = [];
        const writing = await tx.all<{ id: number }>(
          "SELECT id FROM attachments WHERE state = 'writing'",
        );
        for (const { id } of writing) doomed.push(fileName(id), `${fileName(id)}.part`);
        await tx.run("DELETE FROM attachments WHERE state IN ('writing', 'evicted')");
        doomed.push(...(await deleteUnreferencedDrafts(tx)));
        const live = await tx.all<{ id: number }>("SELECT id FROM attachments");
        const keep = new Set(live.map(({ id }) => fileName(id)));
        for (const { id } of live) {
          if (!names.has(fileName(id))) {
            await tx.run("UPDATE attachments SET state = 'evicted' WHERE id = ?", [id]);
          }
        }
        for (const name of names) if (!keep.has(name)) doomed.push(name);
        return doomed;
      }),
    );
    await removeFiles(this.ctx, remove);
  }

  /** Reserves room and a row for a new file, evicting sent and cached files as needed. */
  private reserve(
    ns: NamespaceHandle,
    origin: "draft" | "download",
    remoteId: string | null,
    size: number,
    meta: AttachmentMeta,
  ): Promise<number> {
    const limits = this.ctx.limits;
    if (!Number.isSafeInteger(size) || size < 0 || size > limits.attachmentBytes) {
      return Promise.reject(
        new AttachmentLimitError(
          `An attachment can be at most ${limits.attachmentBytes} bytes; this one is ${size}.`,
        ),
      );
    }
    return this.ctx.serial(async () => {
      let evicted: string[] = [];
      const id = await this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        evicted = await makeRoom(tx, this.ctx, size);
        const now = this.ctx.now();
        const result = await tx.run(
          `INSERT INTO attachments
             (ns, origin, state, remote_id, name, mime_type, bytes, created_ms, accessed_ms)
           VALUES (?, ?, 'writing', ?, ?, ?, ?, ?, ?)`,
          [ns.id, origin, remoteId, meta.name, meta.mimeType, size, now, now],
        );
        return result.lastInsertRowId;
      });
      await removeFiles(this.ctx, evicted);
      return id;
    });
  }

  private finish(id: number, state: "draft" | "cached", bytes: number): Promise<AttachmentRecord> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.transaction(async (tx) => {
        await tx.run(
          "UPDATE attachments SET state = ?, bytes = ?, accessed_ms = ? WHERE id = ? AND state = 'writing'",
          [state, bytes, this.ctx.now(), id],
        );
        return tx.get<Row>(`SELECT ${COLUMNS} FROM attachments WHERE id = ?`, [id]);
      });
      if (!row || row.state !== state) {
        // The namespace was forgotten or cleared while the file was written.
        await removeFiles(this.ctx, [fileName(id)]);
        throw new Error(`Attachment ${id} was removed while it was being stored.`);
      }
      return record(row);
    });
  }

  private async discard(id: number): Promise<void> {
    await this.ctx.serial(() => this.ctx.driver.run("DELETE FROM attachments WHERE id = ?", [id]));
    await removeFiles(this.ctx, [fileName(id), `${fileName(id)}.part`]);
  }
}

/** Evicts least recently used sent and cached files until `size` more bytes and one more file fit. */
async function makeRoom(tx: SqlExecutor, ctx: StorageContext, size: number): Promise<string[]> {
  const limits = ctx.limits;
  const usage = await tx.get<{ files: number; bytes: number | null }>(
    `SELECT COUNT(*) AS files, SUM(bytes) AS bytes FROM attachments WHERE state IN ${LIVE_STATES}`,
  );
  let files = usage?.files ?? 0;
  let bytes = usage?.bytes ?? 0;
  if (files + 1 <= limits.attachmentFiles && bytes + size <= limits.attachmentTotalBytes) return [];
  const candidates = await tx.all<{ id: number; bytes: number }>(
    "SELECT id, bytes FROM attachments WHERE state IN ('sent', 'cached') ORDER BY accessed_ms, id",
  );
  const evicted: string[] = [];
  for (const candidate of candidates) {
    if (files + 1 <= limits.attachmentFiles && bytes + size <= limits.attachmentTotalBytes) break;
    await tx.run("UPDATE attachments SET state = 'evicted' WHERE id = ?", [candidate.id]);
    evicted.push(fileName(candidate.id));
    files--;
    bytes -= candidate.bytes;
  }
  if (files + 1 > limits.attachmentFiles || bytes + size > limits.attachmentTotalBytes) {
    throw new AttachmentLimitError(
      "Draft attachments fill the attachment store; remove some before adding more.",
    );
  }
  return evicted;
}

const UNREFERENCED = `NOT EXISTS (SELECT 1 FROM drafts d, json_each(d.attachments) j WHERE j.value = a.id)
     AND NOT EXISTS (SELECT 1 FROM draft_sends s, json_each(s.attachments) j WHERE j.value = a.id)`;

/**
 * Deletes `draft` attachments no draft or pending send references and
 * returns their file names.
 */
export async function deleteUnreferencedDrafts(tx: SqlExecutor): Promise<string[]> {
  const orphans = await tx.all<{ id: number }>(
    `SELECT a.id FROM attachments a WHERE a.state = 'draft' AND ${UNREFERENCED}`,
  );
  for (const { id } of orphans) await tx.run("DELETE FROM attachments WHERE id = ?", [id]);
  return orphans.map(({ id }) => fileName(id));
}

/**
 * Deletes those of `ids` that are draft files no draft or held/recovered send
 * references any more (they were just removed from one). Files attached but
 * not yet saved into a draft are not touched: only startup reconciliation
 * collects those.
 */
export async function deleteIfUnreferenced(
  tx: SqlExecutor,
  ids: readonly number[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const orphans = await tx.all<{ id: number }>(
    `SELECT a.id FROM attachments a WHERE a.state = 'draft' AND ${UNREFERENCED}
     AND a.id IN (${ids.map(() => "?").join(", ")})`,
    [...ids],
  );
  for (const { id } of orphans) await tx.run("DELETE FROM attachments WHERE id = ?", [id]);
  return orphans.map(({ id }) => fileName(id));
}

/**
 * Deletes a namespace's attachments except draft files when drafts are kept,
 * and returns the file names to remove after the transaction commits.
 */
export async function deleteNamespaceAttachments(
  tx: SqlExecutor,
  nsId: number | null,
  keepDrafts: boolean,
): Promise<string[]> {
  const scope = nsId === null ? "1 = 1" : "ns = ?";
  const params = nsId === null ? [] : [nsId];
  const states = keepDrafts ? "state <> 'draft'" : "1 = 1";
  const rows = await tx.all<{ id: number }>(
    `SELECT id FROM attachments WHERE ${scope} AND ${states}`,
    params,
  );
  await tx.run(`DELETE FROM attachments WHERE ${scope} AND ${states}`, params);
  return rows.flatMap(({ id }) => [fileName(id), `${fileName(id)}.part`]);
}

/**
 * Removes files after their rows are gone; returns how many it couldn't
 * remove (a failure leaves them for `reconcile` at the next start).
 */
export async function removeFiles(ctx: StorageContext, names: readonly string[]): Promise<number> {
  let left = 0;
  for (const name of names) {
    try {
      await ctx.files.remove(name);
    } catch {
      left++;
    }
  }
  return left;
}
