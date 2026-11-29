import { deleteIfUnreferenced, removeFiles } from "./attachments";
import { isLive, StaleNamespaceError, type NamespaceHandle, type StorageContext } from "./context";
import { utf8Length } from "./limits";
import type { SqlExecutor, SqlValue } from "./sql";

/*
 * Composer drafts, keyed by server namespace + thread + conversation binding
 * + child agent; root and child drafts are separate, and new-thread drafts
 * are keyed per project. Attachments are referenced by id from the
 * attachment store, never copied into the draft.
 *
 * A send moves its draft into `draft_sends` together with the operation
 * intent (`Storage.beginSend`), so the composer clears while the outcome is
 * open and nothing typed is lost if the process dies. Success drops the held
 * copy; any other outcome keeps it as a recovered send of the same draft key,
 * with the reason, beside (never merged into) whatever was typed since: the
 * editable draft stays within its bound and the sent text stays whole. An
 * explicit retry of the same command holds the copy again
 * (`OperationJournal.retry`); `restoreRecovery` puts it back into the
 * composer, `discardRecovery` drops it.
 */

export type DraftKey =
  | {
      readonly kind: "thread";
      readonly threadId: string;
      /** `null` before the thread's agent first started. */
      readonly bindingId: string | null;
      /** `null` for the root conversation. */
      readonly childId: string | null;
    }
  | {
      readonly kind: "new_thread";
      /** `null` for a standalone agent thread in a temporary workspace. */
      readonly projectId: string | null;
    };

export type RecoveryKind = "rejected" | "not_received" | "uncertain";

/** Why a send did not go through. */
export interface DraftRecovery {
  readonly kind: RecoveryKind;
  /** The server's message for a rejection, for display. */
  readonly message: string | null;
  /** `class/code` of a rejection, e.g. `conflict/revision.stale`. */
  readonly code: string | null;
  readonly atMs: number;
}

/** A send of a draft that did not go through, kept until the user acts on it. */
export interface RecoveredSend {
  readonly id: number;
  /** The intent it was sent as; `null` once its journal record is gone. */
  readonly commandId: string | null;
  readonly text: string;
  readonly attachments: readonly number[];
  readonly recovery: DraftRecovery;
  readonly createdMs: number;
}

export interface DraftContent {
  readonly text: string;
  /** Attachment ids, in order. */
  readonly attachments: readonly number[];
}

export interface Draft extends DraftContent {
  /** Sends of this draft that did not go through, oldest first. */
  readonly recoveries: readonly RecoveredSend[];
  /** When the editable content was last saved; `null` if only recoveries exist. */
  readonly updatedMs: number | null;
}

export interface RetainedDraft {
  readonly namespace: number;
  readonly instanceId: string;
  readonly retiredReason: string;
  readonly key: DraftKey;
  readonly draft: Draft;
}

/** How long an applied share's id is remembered (`share_imports`). */
export const SHARE_MEMORY_MS = 30 * 24 * 60 * 60 * 1000;

export class DraftTooLargeError extends Error {
  override readonly name = "DraftTooLargeError";
}

export class DraftConflictError extends Error {
  override readonly name = "DraftConflictError";
}

interface KeyRow {
  ns: number;
  instance_id: string;
  retired_reason: string | null;
  scope: "thread" | "new_thread";
  thread_id: string;
  binding_id: string;
  child_id: string;
  project_id: string;
  text: string;
  attachments: string;
}

interface DraftRow extends KeyRow {
  updated_ms: number;
}

interface SendRow extends KeyRow {
  id: number;
  command_id: string | null;
  recovery: string | null;
  created_ms: number;
}

const KEY_WHERE =
  "ns = ? AND scope = ? AND thread_id = ? AND binding_id = ? AND child_id = ? AND project_id = ?";

/** A recovered send put back in front of the composer's content. */
export function composeRestore(send: DraftContent, current: DraftContent): DraftContent {
  return {
    text: current.text ? `${send.text}\n\n${current.text}` : send.text,
    attachments: [
      ...send.attachments,
      ...current.attachments.filter((id) => !send.attachments.includes(id)),
    ],
  };
}

/** Primary-key columns of a draft, in table order. */
export function keyColumns(key: DraftKey): [string, string, string, string, string] {
  return key.kind === "thread"
    ? ["thread", key.threadId, key.bindingId ?? "", key.childId ?? "", ""]
    : ["new_thread", "", "", "", key.projectId ?? ""];
}

function keyOf(row: KeyRow): DraftKey {
  return row.scope === "thread"
    ? {
        kind: "thread",
        threadId: row.thread_id,
        bindingId: row.binding_id || null,
        childId: row.child_id || null,
      }
    : { kind: "new_thread", projectId: row.project_id || null };
}

/** A draft key from its key columns (`keyColumns`), as the journal stores an owner. */
export function keyFromColumns(columns: readonly string[]): DraftKey {
  const [scope = "", threadId = "", bindingId = "", childId = "", projectId = ""] = columns;
  return keyOf({
    scope: scope === "thread" ? "thread" : "new_thread",
    thread_id: threadId,
    binding_id: bindingId,
    child_id: childId,
    project_id: projectId,
  } as KeyRow);
}

function recoveredOf(row: SendRow): RecoveredSend {
  return {
    id: row.id,
    commandId: row.command_id,
    text: row.text,
    attachments: JSON.parse(row.attachments) as number[],
    recovery: JSON.parse(row.recovery!) as DraftRecovery,
    createdMs: row.created_ms,
  };
}

const KEY_COLUMNS =
  "x.ns, n.instance_id, n.retired_reason, x.scope, x.thread_id, x.binding_id, x.child_id, x.project_id, x.text, x.attachments";

interface Collected {
  ns: number;
  instanceId: string;
  retiredReason: string | null;
  key: DraftKey;
  draft: Draft;
}

/** Drafts and recovered sends matching `where` (over `x` and namespace `n`), grouped by key. */
async function collect(db: SqlExecutor, where: string, params: SqlValue[]): Promise<Collected[]> {
  const drafts = await db.all<DraftRow>(
    `SELECT ${KEY_COLUMNS}, x.updated_ms FROM drafts x JOIN namespaces n ON n.id = x.ns
     WHERE ${where}`,
    params,
  );
  const sends = await db.all<SendRow>(
    `SELECT ${KEY_COLUMNS}, x.id, x.command_id, x.recovery, x.created_ms
     FROM draft_sends x JOIN namespaces n ON n.id = x.ns
     WHERE x.recovery IS NOT NULL AND ${where} ORDER BY x.created_ms, x.id`,
    params,
  );
  const groups = new Map<string, Collected>();
  const group = (row: KeyRow) => {
    const id = `${row.ns}\u0000${keyColumns(keyOf(row)).join("\u0000")}`;
    let entry = groups.get(id);
    if (!entry) {
      entry = {
        ns: row.ns,
        instanceId: row.instance_id,
        retiredReason: row.retired_reason,
        key: keyOf(row),
        draft: { text: "", attachments: [], recoveries: [], updatedMs: null },
      };
      groups.set(id, entry);
    }
    return entry;
  };
  for (const row of drafts) {
    const entry = group(row);
    entry.draft = {
      ...entry.draft,
      text: row.text,
      attachments: JSON.parse(row.attachments) as number[],
      updatedMs: row.updated_ms,
    };
  }
  for (const row of sends) {
    const entry = group(row);
    entry.draft = { ...entry.draft, recoveries: [...entry.draft.recoveries, recoveredOf(row)] };
  }
  const latest = (draft: Draft) =>
    Math.max(draft.updatedMs ?? 0, ...draft.recoveries.map((send) => send.createdMs));
  return [...groups.values()].sort((a, b) => latest(b.draft) - latest(a.draft));
}

const X_KEY_WHERE = KEY_WHERE.split(" AND ")
  .map((condition) => `x.${condition}`)
  .join(" AND ");

export class DraftStore {
  constructor(private readonly ctx: StorageContext) {}

  load(ns: NamespaceHandle, key: DraftKey): Promise<Draft | null> {
    return this.ctx.serial(async () => {
      const [found] = await collect(this.ctx.driver, X_KEY_WHERE, [ns.id, ...keyColumns(key)]);
      return found?.draft ?? null;
    });
  }

  list(ns: NamespaceHandle): Promise<{ key: DraftKey; draft: Draft }[]> {
    return this.ctx.serial(async () =>
      (await collect(this.ctx.driver, "x.ns = ?", [ns.id])).map(({ key, draft }) => ({
        key,
        draft,
      })),
    );
  }

  /** Drafts kept from servers that were reset or forgotten, or paired under an earlier phone identity. */
  listRetained(): Promise<RetainedDraft[]> {
    return this.ctx.serial(async () =>
      (await collect(this.ctx.driver, "n.retired_ms IS NOT NULL", [])).map((entry) => ({
        namespace: entry.ns,
        instanceId: entry.instanceId,
        retiredReason: entry.retiredReason ?? "",
        key: entry.key,
        draft: entry.draft,
      })),
    );
  }

  /**
   * Saves a draft's editable content; empty text without attachments deletes
   * it. Attachments must be this namespace's draft files; files this draft no
   * longer references (and nothing else does) are deleted.
   */
  save(ns: NamespaceHandle, key: DraftKey, content: DraftContent): Promise<void> {
    const size = utf8Length(content.text);
    if (size > this.ctx.limits.draftTextBytes) {
      return Promise.reject(
        new DraftTooLargeError(
          `A draft can hold ${this.ctx.limits.draftTextBytes} bytes of text; this one has ${size}.`,
        ),
      );
    }
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        const before = await draftAttachments(tx, ns.id, key);
        await writeDraft(tx, ns.id, key, content, this.ctx.now());
        return deleteIfUnreferenced(
          tx,
          before.filter((id) => !content.attachments.includes(id)),
        );
      });
      await removeFiles(this.ctx, removed);
    });
  }

  /**
   * Writes `content` (the draft with a share added) and records `shareId` as
   * applied, in one transaction; `false`, changing nothing, when that share
   * was already applied. `added` are the attachments made for it: on
   * `false` they are deleted again.
   */
  applyShare(
    ns: NamespaceHandle,
    key: DraftKey,
    shareId: string,
    content: DraftContent,
    added: readonly number[],
  ): Promise<boolean> {
    const size = utf8Length(content.text);
    if (size > this.ctx.limits.draftTextBytes) {
      return Promise.reject(
        new DraftTooLargeError(
          `A draft can hold ${this.ctx.limits.draftTextBytes} bytes of text; with the share it would have ${size}.`,
        ),
      );
    }
    return this.ctx.serial(async () => {
      const { applied, removed } = await this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        const seen = await tx.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM share_imports WHERE share_id = ?",
          [shareId],
        );
        if ((seen?.n ?? 0) > 0) {
          return { applied: false, removed: await deleteIfUnreferenced(tx, added) };
        }
        const before = await draftAttachments(tx, ns.id, key);
        const now = this.ctx.now();
        await writeDraft(tx, ns.id, key, content, now);
        await tx.run("INSERT INTO share_imports (share_id, applied_ms) VALUES (?, ?)", [
          shareId,
          now,
        ]);
        // A month is far longer than any inbox copy can outlive its apply.
        await tx.run("DELETE FROM share_imports WHERE applied_ms < ?", [now - SHARE_MEMORY_MS]);
        const dropped = before.filter((id) => !content.attachments.includes(id));
        return { applied: true, removed: await deleteIfUnreferenced(tx, dropped) };
      });
      await removeFiles(this.ctx, removed);
      return applied;
    });
  }

  /** Deletes the attachments of `ids` no draft or held send references (an apply that failed). */
  discardUnreferenced(ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve();
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction((tx) => deleteIfUnreferenced(tx, ids));
      await removeFiles(this.ctx, removed);
    });
  }

  /** Whether share `shareId` was already applied to a draft. */
  shareApplied(shareId: string): Promise<boolean> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM share_imports WHERE share_id = ?",
        [shareId],
      );
      return (row?.n ?? 0) > 0;
    });
  }

  /**
   * Deletes a draft's editable content (the user threw it away). The
   * operations made for it stay for their receipts but no longer belong to
   * it, so a new draft with the same key doesn't take them over.
   */
  remove(ns: NamespaceHandle, key: DraftKey): Promise<void> {
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        const before = await draftAttachments(tx, ns.id, key);
        await writeDraft(tx, ns.id, key, { text: "", attachments: [] }, this.ctx.now());
        await disown(tx, ns.id, key);
        return deleteIfUnreferenced(tx, before);
      });
      await removeFiles(this.ctx, removed);
    });
  }

  /**
   * Puts a recovered send back into the composer, in front of `current`
   * (the composer's live content, which may be newer than what was saved),
   * in one transaction: the merged content replaces the stored draft and
   * the recovery goes. Files the stored draft held that neither keeps are
   * deleted. Returns the stored draft and the recovered content. Fails with
   * `DraftTooLargeError`, changing nothing, if the result would exceed the
   * draft bound.
   */
  restoreRecovery(
    ns: NamespaceHandle,
    key: DraftKey,
    recoveryId: number,
    current: DraftContent,
  ): Promise<{ readonly draft: Draft | null; readonly recovered: DraftContent }> {
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        const send = await recoveredSend(tx, ns.id, key, recoveryId);
        const { text, attachments } = composeRestore(send, current);
        if (utf8Length(text) > this.ctx.limits.draftTextBytes) {
          throw new DraftTooLargeError(
            "The recovered text and the current draft together exceed the draft bound.",
          );
        }
        const before = await draftAttachments(tx, ns.id, key);
        await tx.run("DELETE FROM draft_sends WHERE id = ?", [recoveryId]);
        await writeDraft(tx, ns.id, key, { text, attachments }, this.ctx.now());
        return {
          files: await deleteIfUnreferenced(
            tx,
            before.filter((id) => !attachments.includes(id)),
          ),
          recovered: { text: send.text, attachments: send.attachments },
        };
      });
      await removeFiles(this.ctx, removed.files);
      const [found] = await collect(this.ctx.driver, X_KEY_WHERE, [ns.id, ...keyColumns(key)]);
      return { draft: found?.draft ?? null, recovered: removed.recovered };
    });
  }

  /** Drops a recovered send and the attachments only it referenced. */
  discardRecovery(ns: NamespaceHandle, key: DraftKey, recoveryId: number): Promise<void> {
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        const send = await recoveredSend(tx, ns.id, key, recoveryId);
        await tx.run("DELETE FROM draft_sends WHERE id = ?", [recoveryId]);
        return deleteIfUnreferenced(tx, send.attachments);
      });
      await removeFiles(this.ctx, removed);
    });
  }

  /**
   * A thread's agent started: the root draft typed before it had a binding
   * becomes the draft of `bindingId`, unless that binding already has one
   * (desktop `composerDrafts.associate`). Recovered sends follow.
   */
  associateBinding(ns: NamespaceHandle, threadId: string, bindingId: string): Promise<void> {
    return this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        const where = `WHERE ns = ? AND scope = 'thread' AND thread_id = ? AND binding_id = ''
          AND child_id = ''`;
        await tx.run(`UPDATE OR IGNORE drafts SET binding_id = ? ${where}`, [
          bindingId,
          ns.id,
          threadId,
        ]);
        await tx.run(`UPDATE draft_sends SET binding_id = ? ${where} AND recovery IS NOT NULL`, [
          bindingId,
          ns.id,
          threadId,
        ]);
        // Operations owned by the binding-less root draft follow it too.
        const unbound: DraftKey = { kind: "thread", threadId, bindingId: null, childId: null };
        const bound: DraftKey = { kind: "thread", threadId, bindingId, childId: null };
        await tx.run("UPDATE operations SET owner = ? WHERE ns = ? AND owner = ?", [
          JSON.stringify(keyColumns(bound)),
          ns.id,
          JSON.stringify(keyColumns(unbound)),
        ]);
      }),
    );
  }

  /**
   * Moves a draft, its recovered sends and the operations made for it to
   * another key, e.g. a new-thread draft to the thread `threads.create`
   * just made. Refuses, keeping both, when `to` already holds a draft or a
   * recovered send.
   */
  move(ns: NamespaceHandle, from: DraftKey, to: DraftKey): Promise<void> {
    return this.ctx.serial(() =>
      this.ctx.driver.transaction(async (tx) => {
        if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
        const target = [ns.id, ...keyColumns(to)];
        const taken =
          (await tx.get(`SELECT 1 AS present FROM drafts WHERE ${KEY_WHERE}`, target)) ??
          (await tx.get(
            `SELECT 1 AS present FROM draft_sends WHERE ${KEY_WHERE} AND recovery IS NOT NULL`,
            target,
          ));
        if (taken) throw new DraftConflictError("The destination already has a draft.");
        const set = "SET scope = ?, thread_id = ?, binding_id = ?, child_id = ?, project_id = ?";
        const source = [ns.id, ...keyColumns(from)];
        await tx.run(`UPDATE drafts ${set} WHERE ${KEY_WHERE}`, [...keyColumns(to), ...source]);
        await tx.run(`UPDATE draft_sends ${set} WHERE ${KEY_WHERE} AND recovery IS NOT NULL`, [
          ...keyColumns(to),
          ...source,
        ]);
        // What was made for the draft (its threads.create, its sends) follows it.
        await tx.run("UPDATE operations SET owner = ? WHERE ns = ? AND owner = ?", [
          JSON.stringify(keyColumns(to)),
          ns.id,
          JSON.stringify(keyColumns(from)),
        ]);
      }),
    );
  }

  /** Deletes a draft, and its recovered sends, kept from a retired namespace. */
  discardRetained(namespace: number, key: DraftKey): Promise<void> {
    return this.ctx.serial(async () => {
      const removed = await this.ctx.driver.transaction(async (tx) => {
        const params = [namespace, ...keyColumns(key)];
        const ids = await draftAttachments(tx, namespace, key);
        const sends = await tx.all<{ attachments: string }>(
          `SELECT attachments FROM draft_sends WHERE ${KEY_WHERE} AND recovery IS NOT NULL`,
          params,
        );
        for (const send of sends) ids.push(...(JSON.parse(send.attachments) as number[]));
        await tx.run(`DELETE FROM drafts WHERE ${KEY_WHERE}`, params);
        await tx.run(`DELETE FROM draft_sends WHERE ${KEY_WHERE} AND recovery IS NOT NULL`, params);
        await disown(tx, namespace, key);
        return deleteIfUnreferenced(tx, ids);
      });
      await removeFiles(this.ctx, removed);
    });
  }
}

/**
 * The operations made for a deleted draft stay for their receipts, but
 * belong to no draft any more.
 */
async function disown(tx: SqlExecutor, nsId: number, key: DraftKey): Promise<void> {
  await tx.run("UPDATE operations SET owner = NULL WHERE ns = ? AND owner = ?", [
    nsId,
    JSON.stringify(keyColumns(key)),
  ]);
}

async function draftAttachments(tx: SqlExecutor, nsId: number, key: DraftKey): Promise<number[]> {
  const row = await tx.get<{ attachments: string }>(
    `SELECT attachments FROM drafts WHERE ${KEY_WHERE}`,
    [nsId, ...keyColumns(key)],
  );
  return row ? (JSON.parse(row.attachments) as number[]) : [];
}

async function recoveredSend(
  tx: SqlExecutor,
  nsId: number,
  key: DraftKey,
  recoveryId: number,
): Promise<{ text: string; attachments: number[] }> {
  const row = await tx.get<{ text: string; attachments: string }>(
    `SELECT text, attachments FROM draft_sends
     WHERE id = ? AND ${KEY_WHERE} AND recovery IS NOT NULL`,
    [recoveryId, nsId, ...keyColumns(key)],
  );
  if (!row) throw new Error(`Draft has no recovered send ${recoveryId}.`);
  return { text: row.text, attachments: JSON.parse(row.attachments) as number[] };
}

/** Upserts or deletes one draft's editable content. */
export async function writeDraft(
  tx: SqlExecutor,
  nsId: number,
  key: DraftKey,
  content: DraftContent,
  now: number,
): Promise<void> {
  const params: SqlValue[] = [nsId, ...keyColumns(key)];
  if (content.text === "" && content.attachments.length === 0) {
    await tx.run(`DELETE FROM drafts WHERE ${KEY_WHERE}`, params);
    return;
  }
  const attachments = await ownedDraftAttachments(tx, nsId, content.attachments);
  await tx.run(
    `INSERT INTO drafts (ns, scope, thread_id, binding_id, child_id, project_id,
                         text, attachments, updated_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (ns, scope, thread_id, binding_id, child_id, project_id) DO UPDATE SET
       text = excluded.text, attachments = excluded.attachments, updated_ms = excluded.updated_ms`,
    [...params, content.text, JSON.stringify(attachments), now],
  );
}

/** The distinct ids of `ids`, after checking they are all draft files of namespace `nsId`. */
async function ownedDraftAttachments(
  tx: SqlExecutor,
  nsId: number,
  ids: readonly number[],
): Promise<number[]> {
  const attachments = [...new Set(ids)];
  if (attachments.length === 0) return attachments;
  const owned = await tx.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM attachments
     WHERE ns = ? AND state = 'draft' AND id IN (${attachments.map(() => "?").join(", ")})`,
    [nsId, ...attachments],
  );
  if (owned?.count !== attachments.length) {
    throw new Error("A draft can only reference this server's draft attachments.");
  }
  return attachments;
}

/**
 * Moves the content of a send into `draft_sends` and clears the draft;
 * returns files of attachments the draft held but the send does not.
 * `call` is the exact call without images, kept for an explicit retry.
 */
export async function holdSend(
  tx: SqlExecutor,
  nsId: number,
  commandId: string,
  key: DraftKey,
  content: DraftContent,
  now: number,
  call: string | null = null,
): Promise<string[]> {
  const attachments = await ownedDraftAttachments(tx, nsId, content.attachments);
  const before = await draftAttachments(tx, nsId, key);
  // The held copy keeps its attachments referenced (still `draft` files, never
  // evicted) until the outcome is known.
  await tx.run(
    `INSERT INTO draft_sends (command_id, ns, scope, thread_id, binding_id, child_id, project_id,
                              text, attachments, created_ms, call)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [commandId, nsId, ...keyColumns(key), content.text, JSON.stringify(attachments), now, call],
  );
  await tx.run(`DELETE FROM drafts WHERE ${KEY_WHERE}`, [nsId, ...keyColumns(key)]);
  return deleteIfUnreferenced(
    tx,
    before.filter((id) => !attachments.includes(id)),
  );
}

/** The exact call a send was held with, without its images, and its attachment ids. */
export interface HeldCall {
  readonly call: string;
  readonly attachments: readonly number[];
}

/** The call and attachment ids a send of `commandId` was held with, for an explicit retry. */
export async function heldCall(db: SqlExecutor, commandId: string): Promise<HeldCall | null> {
  const row = await db.get<{ call: string | null; attachments: string }>(
    "SELECT call, attachments FROM draft_sends WHERE command_id = ?",
    [commandId],
  );
  if (!row || row.call === null) return null;
  return { call: row.call, attachments: JSON.parse(row.attachments) as number[] };
}

/**
 * Settles the held content of a resolved send: success drops it (its files
 * become evictable copies of sent attachments); any other outcome keeps it
 * as a recovered send with the reason.
 */
export async function settleSend(
  tx: SqlExecutor,
  commandId: string,
  recovery: DraftRecovery | null,
): Promise<void> {
  const send = await tx.get<{ id: number; attachments: string }>(
    "SELECT id, attachments FROM draft_sends WHERE command_id = ? AND recovery IS NULL",
    [commandId],
  );
  if (!send) return;
  if (recovery) {
    await tx.run("UPDATE draft_sends SET recovery = ? WHERE id = ?", [
      JSON.stringify(recovery),
      send.id,
    ]);
    return;
  }
  const held = JSON.parse(send.attachments) as number[];
  if (held.length > 0) {
    await tx.run(
      `UPDATE attachments SET state = 'sent' WHERE state = 'draft'
       AND id IN (${held.map(() => "?").join(", ")})`,
      held,
    );
  }
  await tx.run("DELETE FROM draft_sends WHERE id = ?", [send.id]);
}

/** An explicit retry of `commandId`: its recovered content is held again until the new outcome. */
export async function holdAgain(tx: SqlExecutor, commandId: string): Promise<void> {
  await tx.run("UPDATE draft_sends SET recovery = NULL WHERE command_id = ?", [commandId]);
}

/**
 * The namespace's open sends lose their journal records (the server is
 * forgotten): keep their content as uncertain recovered sends.
 */
export async function abandonHeldSends(tx: SqlExecutor, nsId: number, now: number): Promise<void> {
  const recovery: DraftRecovery = { kind: "uncertain", message: null, code: null, atMs: now };
  await tx.run("UPDATE draft_sends SET recovery = ? WHERE ns = ? AND recovery IS NULL", [
    JSON.stringify(recovery),
    nsId,
  ]);
}
