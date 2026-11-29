import type {
  AgentOutput,
  AgentsListResult,
  MessageQueue,
  Project,
  SubagentInfo,
  ThreadSummary,
  TimelineItem,
} from "@melonsmasher/noli-contracts";

import {
  CURRENT_NAMESPACE,
  currentParams,
  isCurrent,
  type NamespaceHandle,
  type StorageContext,
} from "./context";
import { utf8Length } from "./limits";
import { toPosition, type StreamPosition } from "./position";
import type { ShellView, ThreadState, ThreadView } from "./read-models";
import type { SqlExecutor, SqlValue } from "./sql";

/*
 * Server-keyed read models (desktop `thread-cache.ts` semantics on SQLite):
 * per machine the inbox rows; per thread its summary, the `before` cursor,
 * the last queue snapshot and its items as separate rows keyed
 * `[thread, item id]`; child rosters and histories. The server stays the
 * source of truth and replaces all of it on reconnect.
 *
 * `commit` writes any number of read models and their stream positions in
 * one transaction. Its receipt is the acknowledge boundary: a position is
 * durable only once it is in a receipt, and an aborted commit changes
 * nothing.
 */

export interface CachedShell {
  readonly view: ShellView;
  /** When live data last reached the cache: what "last known" is dated by. */
  readonly savedMs: number;
}

export interface CachedThread extends ThreadView {
  readonly position: StreamPosition;
  readonly savedMs: number;
}

/** The newest part of a cached transcript, for the first paint. */
export interface ThreadWindow extends CachedThread {
  /** Cached items older than `items`, loadable with `loadOlderItems`. */
  readonly olderCached: number;
  /** Encoded bytes of `items`. */
  readonly bytes: number;
}

export interface ItemPage {
  readonly items: readonly TimelineItem[];
  readonly olderCached: number;
  readonly bytes: number;
}

export interface WindowLimits {
  readonly rows: number;
  readonly bytes: number;
}

export interface ChildTransition {
  readonly status: string;
  readonly createdMs: number;
}

/** Desktop `CachedChildMetadata`. */
export interface CachedChildRoster {
  readonly roster: AgentsListResult | null;
  readonly agents: readonly SubagentInfo[];
  readonly transitions: Readonly<Record<string, readonly ChildTransition[]>>;
}

export interface CachedChildHistory {
  readonly pages: readonly AgentOutput[];
  readonly returnedReport?: string;
}

export interface CachedChildren extends CachedChildRoster {
  readonly children: Readonly<Record<string, CachedChildHistory>>;
}

export type CacheChange =
  | {
      readonly kind: "shell";
      readonly ns: NamespaceHandle;
      readonly view: ShellView;
      /** Threads the shell reported deleted; their conversations are dropped. */
      readonly deletedThreads: readonly string[];
    }
  | {
      readonly kind: "thread";
      readonly ns: NamespaceHandle;
      readonly threadId: string;
      readonly state: ThreadState;
    }
  | {
      readonly kind: "child_roster";
      readonly ns: NamespaceHandle;
      readonly threadId: string;
      readonly bindingId: string | null;
      readonly roster: CachedChildRoster;
    }
  | {
      readonly kind: "child_history";
      readonly ns: NamespaceHandle;
      readonly threadId: string;
      readonly bindingId: string | null;
      readonly childId: string;
      readonly history: CachedChildHistory;
    };

export type StreamName = "shell" | `thread/${string}`;

export interface CommittedPosition {
  readonly ns: number;
  readonly stream: StreamName;
  readonly position: StreamPosition;
}

export interface CommitReceipt {
  /** Stream positions now durable together with their read models. */
  readonly committed: readonly CommittedPosition[];
  /** Changes not written: stale namespace handle or a deleted thread. */
  readonly dropped: number;
}

interface WrittenShell {
  readonly kind: "shell";
  readonly generation: number;
  readonly rows: ReadonlyMap<string, Project | ThreadSummary>;
}

interface WrittenItem {
  readonly item: TimelineItem;
  readonly bytes: number;
}

interface WrittenThread {
  readonly kind: "thread";
  readonly generation: number;
  readonly items: ReadonlyMap<string, WrittenItem>;
}

type Written = WrittenShell | WrittenThread;

interface ThreadRow {
  summary: string;
  position: string;
  before: string | null;
  incomplete: number;
  queued: string | null;
  item_index: string;
  saved_ms: number;
}

/** `[item id, encoded bytes]` in transcript order. */
type ItemIndex = [string, number][];

const CURRENT = CURRENT_NAMESPACE;

export class CacheStore {
  /**
   * What this process last wrote for each read model, by object identity:
   * rows and items are immutable, so an unchanged object needs no write.
   * Missing or from another generation means "rewrite everything".
   */
  private readonly written = new Map<string, Written>();
  private readonly pinned = new Set<string>();
  /** Threads deleted in this process; late writes for them are dropped. */
  private readonly deleted = new Set<string>();

  constructor(private readonly ctx: StorageContext) {}

  /** Keeps a conversation (an open thread) out of LRU eviction. */
  pin(ns: NamespaceHandle, threadId: string): void {
    this.pinned.add(conversationKey(ns.id, threadId));
  }

  unpin(ns: NamespaceHandle, threadId: string): void {
    this.pinned.delete(conversationKey(ns.id, threadId));
  }

  /** Forgets this process's write state for a namespace (it was cleared or retired). */
  forgetWritten(nsId?: number): void {
    if (nsId === undefined) {
      this.written.clear();
      return;
    }
    for (const key of this.written.keys()) {
      if (key === `shell/${nsId}` || key.startsWith(`thread/${nsId}/`)) this.written.delete(key);
    }
  }

  /** The stream position a resumed stream continues after; `null` means start with a snapshot. */
  position(ns: NamespaceHandle, stream: StreamName): Promise<StreamPosition | null> {
    return this.ctx.serial(async () => {
      const row =
        stream === "shell"
          ? await this.ctx.driver.get<{ position: string }>(
              `SELECT s.position FROM shells s ${CURRENT} WHERE s.ns = n.id`,
              [...currentParams(ns)],
            )
          : await this.ctx.driver.get<{ position: string }>(
              `SELECT t.position FROM threads t ${CURRENT} WHERE t.ns = n.id AND t.thread_id = ?`,
              [...currentParams(ns), stream.slice("thread/".length)],
            );
      return row ? toPosition(row.position) : null;
    });
  }

  loadShell(ns: NamespaceHandle): Promise<CachedShell | null> {
    return this.ctx.serial(async () => {
      const driver = this.ctx.driver;
      const shell = await driver.get<{ position: string; saved_ms: number }>(
        `SELECT s.position, s.saved_ms FROM shells s ${CURRENT} WHERE s.ns = n.id`,
        [...currentParams(ns)],
      );
      if (!shell) return null;
      const rows = await driver.all<{ kind: string; id: string; body: string }>(
        "SELECT kind, id, body FROM shell_rows WHERE ns = ?",
        [ns.id],
      );
      const projects = new Map<string, Project>();
      const threads = new Map<string, ThreadSummary>();
      const written = new Map<string, Project | ThreadSummary>();
      for (const row of rows) {
        if (row.kind === "project") {
          const project = JSON.parse(row.body) as Project;
          projects.set(row.id, project);
          written.set(`project/${row.id}`, project);
        } else {
          const thread = JSON.parse(row.body) as ThreadSummary;
          threads.set(row.id, thread);
          written.set(`thread/${row.id}`, thread);
        }
      }
      this.written.set(`shell/${ns.id}`, {
        kind: "shell",
        generation: ns.generation,
        rows: written,
      });
      return {
        view: { projects, threads, position: toPosition(shell.position) },
        savedMs: shell.saved_ms,
      };
    });
  }

  /**
   * The first paint of a cached thread: the newest items up to
   * `limits.coldOpenRows` rows and `limits.coldOpenBytes` encoded bytes, and
   * always at least one item.
   */
  loadThreadWindow(
    ns: NamespaceHandle,
    threadId: string,
    window: WindowLimits = {
      rows: this.ctx.limits.coldOpenRows,
      bytes: this.ctx.limits.coldOpenBytes,
    },
  ): Promise<ThreadWindow | null> {
    return this.ctx.serial(async () => {
      const row = await this.threadRow(ns, threadId);
      if (!row) return null;
      const index = JSON.parse(row.item_index) as ItemIndex;
      const page = await this.page(ns.id, threadId, index, index.length, window);
      if (!page) return null;
      await this.touch(ns.id, threadId);
      return { ...decodeThread(row, page.items), olderCached: page.olderCached, bytes: page.bytes };
    });
  }

  /** Cached items older than `beforeItemId`, newest first within the limits. */
  loadOlderItems(
    ns: NamespaceHandle,
    threadId: string,
    beforeItemId: string,
    window: WindowLimits = {
      rows: this.ctx.limits.coldOpenRows,
      bytes: this.ctx.limits.coldOpenBytes,
    },
  ): Promise<ItemPage | null> {
    return this.ctx.serial(async () => {
      const row = await this.threadRow(ns, threadId);
      if (!row) return null;
      const index = JSON.parse(row.item_index) as ItemIndex;
      const end = index.findIndex(([id]) => id === beforeItemId);
      if (end < 0) return null;
      return this.page(ns.id, threadId, index, end, window);
    });
  }

  /**
   * The whole cached conversation, for hydrating the live view. Saving the
   * view it returns (or one derived from it) writes only what changed.
   */
  loadThread(ns: NamespaceHandle, threadId: string): Promise<CachedThread | null> {
    return this.ctx.serial(async () => {
      const row = await this.threadRow(ns, threadId);
      if (!row) return null;
      const index = JSON.parse(row.item_index) as ItemIndex;
      const bodies = await this.ctx.driver.all<{ item_id: string; body: string }>(
        "SELECT item_id, body FROM thread_items WHERE ns = ? AND thread_id = ?",
        [ns.id, threadId],
      );
      const byId = new Map(bodies.map((body) => [body.item_id, body.body]));
      const items: TimelineItem[] = [];
      const written = new Map<string, WrittenItem>();
      for (const [id, bytes] of index) {
        const body = byId.get(id);
        if (body === undefined) return null;
        const item = JSON.parse(body) as TimelineItem;
        items.push(item);
        written.set(id, { item, bytes });
      }
      this.written.set(threadKey(ns.id, threadId), {
        kind: "thread",
        generation: ns.generation,
        items: written,
      });
      await this.touch(ns.id, threadId);
      return decodeThread(row, items);
    });
  }

  loadChildren(
    ns: NamespaceHandle,
    threadId: string,
    bindingId: string | null,
  ): Promise<CachedChildren | null> {
    return this.ctx.serial(async () => {
      const params = [...currentParams(ns), threadId, bindingId ?? ""];
      const roster = await this.ctx.driver.get<{ body: string }>(
        `SELECT c.body FROM child_rosters c ${CURRENT}
         WHERE c.ns = n.id AND c.thread_id = ? AND c.binding_id = ?`,
        params,
      );
      const histories = await this.ctx.driver.all<{ child_id: string; body: string }>(
        `SELECT c.child_id, c.body FROM child_histories c ${CURRENT}
         WHERE c.ns = n.id AND c.thread_id = ? AND c.binding_id = ?`,
        params,
      );
      if (!roster && histories.length === 0) return null;
      const children: Record<string, CachedChildHistory> = {};
      for (const history of histories) {
        children[history.child_id] = JSON.parse(history.body) as CachedChildHistory;
      }
      const metadata: CachedChildRoster = roster
        ? (JSON.parse(roster.body) as CachedChildRoster)
        : { roster: null, agents: [], transitions: {} };
      return { ...metadata, children };
    });
  }

  /**
   * Writes read models and their positions in one transaction, then evicts
   * least recently used conversations beyond the limits (never pinned ones).
   * Rejects, with storage unchanged, if any statement fails.
   */
  commit(batch: readonly CacheChange[]): Promise<CommitReceipt> {
    // One write per read model: each write diffs against what is stored, so
    // two changes of one model in one transaction would diff against a stale
    // baseline.
    const changes = [...coalesceChanges(batch).values()];
    return this.ctx.serial(async () => {
      const next = new Map<string, Written | null>();
      const deletedNow = new Set<string>();
      let receipt: CommitReceipt;
      try {
        receipt = await this.ctx.driver.transaction(async (tx) => {
          const live = new Map<string, boolean>();
          const current = async (ns: NamespaceHandle) => {
            const key = `${ns.id}/${ns.generation}`;
            let value = live.get(key);
            if (value === undefined) live.set(key, (value = await isCurrent(tx, ns)));
            return value;
          };
          const committed: CommittedPosition[] = [];
          let dropped = 0;
          for (const change of changes) {
            const deletions =
              change.kind === "shell"
                ? change.deletedThreads
                : change.kind === "thread" && change.state !== null && "deleted" in change.state
                  ? [change.threadId]
                  : [];
            if (deletions.length === 0 || !(await current(change.ns))) continue;
            for (const threadId of deletions) {
              await deleteConversation(tx, change.ns.id, threadId);
              deletedNow.add(conversationKey(change.ns.id, threadId));
              next.set(threadKey(change.ns.id, threadId), null);
            }
          }
          for (const change of changes) {
            if (!(await current(change.ns))) {
              dropped++;
              continue;
            }
            if (change.kind === "shell") {
              if (change.view.position === null) continue;
              await this.writeShell(tx, change.ns, change.view, next);
              committed.push({ ns: change.ns.id, stream: "shell", position: change.view.position });
              continue;
            }
            const conversation = conversationKey(change.ns.id, change.threadId);
            if (this.deleted.has(conversation) || deletedNow.has(conversation)) {
              if (!(change.kind === "thread" && change.state && "deleted" in change.state)) {
                dropped++;
              }
              continue;
            }
            if (change.kind === "thread") {
              const state = change.state;
              if (state === null || "deleted" in state || state.position === null) continue;
              await this.writeThread(tx, change.ns, change.threadId, state, next);
              committed.push({
                ns: change.ns.id,
                stream: `thread/${change.threadId}`,
                position: state.position,
              });
            } else if (change.kind === "child_roster") {
              const body = JSON.stringify(change.roster);
              await tx.run(
                `INSERT INTO child_rosters (ns, thread_id, binding_id, body, bytes, accessed_ms)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (ns, thread_id, binding_id) DO UPDATE SET
                   body = excluded.body, bytes = excluded.bytes, accessed_ms = excluded.accessed_ms`,
                [
                  change.ns.id,
                  change.threadId,
                  change.bindingId ?? "",
                  body,
                  utf8Length(body),
                  this.ctx.now(),
                ],
              );
            } else {
              const body = JSON.stringify(change.history);
              await tx.run(
                `INSERT INTO child_histories
                   (ns, thread_id, binding_id, child_id, body, bytes, accessed_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (ns, thread_id, binding_id, child_id) DO UPDATE SET
                   body = excluded.body, bytes = excluded.bytes, accessed_ms = excluded.accessed_ms`,
                [
                  change.ns.id,
                  change.threadId,
                  change.bindingId ?? "",
                  change.childId,
                  body,
                  utf8Length(body),
                  this.ctx.now(),
                ],
              );
            }
          }
          const evicted = await this.evict(tx, next);
          // A position is durable only if its read model survived eviction.
          const kept = committed.filter(
            (entry) =>
              entry.stream === "shell" ||
              !evicted.has(conversationKey(entry.ns, entry.stream.slice("thread/".length))),
          );
          return { committed: kept, dropped: dropped + committed.length - kept.length };
        });
      } catch (error) {
        // Storage is unchanged; drop what this process assumed so the next
        // write of these read models rewrites them in full.
        for (const key of next.keys()) this.written.delete(key);
        throw error;
      }
      for (const [key, value] of next) {
        if (value) this.written.set(key, value);
        else this.written.delete(key);
      }
      for (const key of deletedNow) this.deleted.add(key);
      return receipt;
    });
  }

  /** Drops a thread's cached conversation (the thread was deleted). Remote data is untouched. */
  deleteThread(ns: NamespaceHandle, threadId: string): Promise<CommitReceipt> {
    return this.commit([{ kind: "thread", ns, threadId, state: { deleted: true } }]);
  }

  private async writeShell(
    tx: SqlExecutor,
    ns: NamespaceHandle,
    view: ShellView,
    next: Map<string, Written | null>,
  ): Promise<void> {
    const key = `shell/${ns.id}`;
    const previous = this.written.get(key);
    const exists = await tx.get("SELECT 1 AS present FROM shells WHERE ns = ?", [ns.id]);
    const fresh = exists && previous?.kind === "shell" && previous.generation === ns.generation;
    await tx.run(
      `INSERT INTO shells (ns, position, saved_ms) VALUES (?, ?, ?)
       ON CONFLICT (ns) DO UPDATE SET position = excluded.position, saved_ms = excluded.saved_ms`,
      [ns.id, view.position, this.ctx.now()],
    );
    const rows = new Map<string, Project | ThreadSummary>();
    for (const [id, project] of view.projects) rows.set(`project/${id}`, project);
    for (const [id, thread] of view.threads) rows.set(`thread/${id}`, thread);
    if (!fresh) await tx.run("DELETE FROM shell_rows WHERE ns = ?", [ns.id]);
    for (const [rowKey, row] of rows) {
      if (fresh && previous.rows.get(rowKey) === row) continue;
      const [kind, id] = splitRowKey(rowKey);
      await tx.run(
        `INSERT INTO shell_rows (ns, kind, id, body) VALUES (?, ?, ?, ?)
         ON CONFLICT (ns, kind, id) DO UPDATE SET body = excluded.body`,
        [ns.id, kind, id, JSON.stringify(row)],
      );
    }
    if (fresh) {
      for (const rowKey of previous.rows.keys()) {
        if (rows.has(rowKey)) continue;
        const [kind, id] = splitRowKey(rowKey);
        await tx.run("DELETE FROM shell_rows WHERE ns = ? AND kind = ? AND id = ?", [
          ns.id,
          kind,
          id,
        ]);
      }
    }
    next.set(key, { kind: "shell", generation: ns.generation, rows });
  }

  private async writeThread(
    tx: SqlExecutor,
    ns: NamespaceHandle,
    threadId: string,
    view: ThreadView,
    next: Map<string, Written | null>,
  ): Promise<void> {
    const key = threadKey(ns.id, threadId);
    const previous = this.written.get(key);
    const exists = await tx.get("SELECT 1 AS present FROM threads WHERE ns = ? AND thread_id = ?", [
      ns.id,
      threadId,
    ]);
    const fresh = exists && previous?.kind === "thread" && previous.generation === ns.generation;
    const items = new Map<string, WrittenItem>();
    const changed: [string, string][] = [];
    const index: ItemIndex = [];
    let bytes = 0;
    for (const item of view.items) {
      // The reducer keeps ids unique; a repeated id would duplicate a row on load.
      if (items.has(item.id)) continue;
      let entry = fresh ? previous.items.get(item.id) : undefined;
      if (entry?.item !== item) {
        const body = JSON.stringify(item);
        entry = { item, bytes: utf8Length(body) };
        changed.push([item.id, body]);
      }
      items.set(item.id, entry);
      index.push([item.id, entry.bytes]);
      bytes += entry.bytes;
    }
    const summary = JSON.stringify(view.thread);
    const queued = view.queued ? JSON.stringify(view.queued) : null;
    bytes += utf8Length(summary) + (queued === null ? 0 : utf8Length(queued));
    const now = this.ctx.now();
    await tx.run(
      `INSERT INTO threads (ns, thread_id, summary, position, before, incomplete, queued,
                            item_index, bytes, saved_ms, accessed_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (ns, thread_id) DO UPDATE SET
         summary = excluded.summary, position = excluded.position, before = excluded.before,
         incomplete = excluded.incomplete, queued = excluded.queued,
         item_index = excluded.item_index, bytes = excluded.bytes,
         saved_ms = excluded.saved_ms, accessed_ms = excluded.accessed_ms`,
      [
        ns.id,
        threadId,
        summary,
        view.position,
        view.before,
        view.incomplete ? 1 : 0,
        queued,
        JSON.stringify(index),
        bytes,
        now,
        now,
      ],
    );
    if (!fresh) {
      await tx.run("DELETE FROM thread_items WHERE ns = ? AND thread_id = ?", [ns.id, threadId]);
    } else {
      for (const id of previous.items.keys()) {
        if (items.has(id)) continue;
        await tx.run("DELETE FROM thread_items WHERE ns = ? AND thread_id = ? AND item_id = ?", [
          ns.id,
          threadId,
          id,
        ]);
      }
    }
    for (const [id, body] of changed) {
      await tx.run(
        `INSERT INTO thread_items (ns, thread_id, item_id, body) VALUES (?, ?, ?, ?)
         ON CONFLICT (ns, thread_id, item_id) DO UPDATE SET body = excluded.body`,
        [ns.id, threadId, id, body],
      );
    }
    next.set(key, { kind: "thread", generation: ns.generation, items });
  }

  /** Evicts conversations beyond the limits; returns their conversation keys. */
  private async evict(tx: SqlExecutor, next: Map<string, Written | null>): Promise<Set<string>> {
    const evicted = new Set<string>();
    const conversations = await tx.all<{ ns: number; thread_id: string; bytes: number }>(
      `SELECT ns, thread_id, SUM(bytes) AS bytes, MAX(accessed_ms) AS accessed FROM (
         SELECT ns, thread_id, bytes, accessed_ms FROM threads
         UNION ALL SELECT ns, thread_id, bytes, accessed_ms FROM child_rosters
         UNION ALL SELECT ns, thread_id, bytes, accessed_ms FROM child_histories
       ) GROUP BY ns, thread_id ORDER BY accessed, ns, thread_id`,
    );
    let count = conversations.length;
    let bytes = conversations.reduce((total, row) => total + row.bytes, 0);
    for (const row of conversations) {
      if (count <= this.ctx.limits.conversations && bytes <= this.ctx.limits.conversationBytes) {
        break;
      }
      if (this.pinned.has(conversationKey(row.ns, row.thread_id))) continue;
      await deleteConversation(tx, row.ns, row.thread_id);
      next.set(threadKey(row.ns, row.thread_id), null);
      evicted.add(conversationKey(row.ns, row.thread_id));
      count--;
      bytes -= row.bytes;
    }
    return evicted;
  }

  private threadRow(ns: NamespaceHandle, threadId: string): Promise<ThreadRow | null> {
    return this.ctx.driver.get<ThreadRow>(
      `SELECT t.summary, t.position, t.before, t.incomplete, t.queued, t.item_index, t.saved_ms
       FROM threads t ${CURRENT} WHERE t.ns = n.id AND t.thread_id = ?`,
      [...currentParams(ns), threadId],
    );
  }

  /** Items of `index` before `end`, newest first within `window`, returned oldest first. */
  private async page(
    nsId: number,
    threadId: string,
    index: ItemIndex,
    end: number,
    window: WindowLimits,
  ): Promise<ItemPage | null> {
    let start = end;
    let bytes = 0;
    while (start > 0 && end - start < window.rows) {
      const size = index[start - 1]![1];
      if (start < end && bytes + size > window.bytes) break;
      bytes += size;
      start--;
    }
    const ids = index.slice(start, end).map(([id]) => id);
    const bodies =
      ids.length === 0
        ? []
        : await this.ctx.driver.all<{ item_id: string; body: string }>(
            `SELECT item_id, body FROM thread_items WHERE ns = ? AND thread_id = ?
             AND item_id IN (${ids.map(() => "?").join(", ")})`,
            [nsId, threadId, ...ids] satisfies SqlValue[],
          );
    const byId = new Map(bodies.map((body) => [body.item_id, body.body]));
    const items: TimelineItem[] = [];
    for (const id of ids) {
      const body = byId.get(id);
      if (body === undefined) return null;
      items.push(JSON.parse(body) as TimelineItem);
    }
    return { items, olderCached: start, bytes };
  }

  private async touch(nsId: number, threadId: string): Promise<void> {
    const now = this.ctx.now();
    await this.ctx.driver.run("UPDATE threads SET accessed_ms = ? WHERE ns = ? AND thread_id = ?", [
      now,
      nsId,
      threadId,
    ]);
  }
}

function decodeThread(row: ThreadRow, items: readonly TimelineItem[]): CachedThread {
  return {
    thread: JSON.parse(row.summary) as ThreadSummary,
    items,
    before: row.before,
    incomplete: row.incomplete === 1,
    queued: row.queued === null ? null : (JSON.parse(row.queued) as MessageQueue),
    position: toPosition(row.position),
    savedMs: row.saved_ms,
  };
}

function splitRowKey(key: string): ["project" | "thread", string] {
  const slash = key.indexOf("/");
  return [key.slice(0, slash) as "project" | "thread", key.slice(slash + 1)];
}

function threadKey(nsId: number, threadId: string): string {
  return `thread/${nsId}/${threadId}`;
}

/** The read model a change writes; changes with one key replace each other. */
export function changeKey(change: CacheChange): string {
  const ns = `${change.ns.id}/${change.ns.generation}`;
  switch (change.kind) {
    case "shell":
      return `shell/${ns}`;
    case "thread":
      return `thread/${ns}/${change.threadId}`;
    case "child_roster":
      return `roster/${ns}/${change.threadId}/${change.bindingId ?? ""}`;
    case "child_history":
      return `child/${ns}/${change.threadId}/${change.bindingId ?? ""}/${change.childId}`;
  }
}

/**
 * Folds a newer change of a read model into an older one: the newer value
 * wins, but obligations of the older one stay (threads a shell reported
 * deleted, a thread's deletion).
 */
export function mergeChanges(older: CacheChange, newer: CacheChange): CacheChange {
  if (older.kind === "shell" && newer.kind === "shell" && older.deletedThreads.length > 0) {
    return {
      ...newer,
      deletedThreads: [...new Set([...older.deletedThreads, ...newer.deletedThreads])],
    };
  }
  if (older.kind === "thread" && older.state !== null && "deleted" in older.state) return older;
  return newer;
}

/** The changes of `batch`, one per read model, in first-seen order. */
export function coalesceChanges(batch: readonly CacheChange[]): Map<string, CacheChange> {
  const merged = new Map<string, CacheChange>();
  for (const change of batch) {
    const key = changeKey(change);
    const older = merged.get(key);
    merged.set(key, older ? mergeChanges(older, change) : change);
  }
  return merged;
}

function conversationKey(nsId: number, threadId: string): string {
  return `${nsId}/${threadId}`;
}

/** Deletes a thread's transcript, its position and its child caches. */
export async function deleteConversation(
  tx: SqlExecutor,
  nsId: number,
  threadId: string,
): Promise<void> {
  await tx.run("DELETE FROM threads WHERE ns = ? AND thread_id = ?", [nsId, threadId]);
  await tx.run("DELETE FROM child_rosters WHERE ns = ? AND thread_id = ?", [nsId, threadId]);
  await tx.run("DELETE FROM child_histories WHERE ns = ? AND thread_id = ?", [nsId, threadId]);
}

/** Deletes every read model of a namespace, positions included. */
export async function deleteReadModels(tx: SqlExecutor, nsId: number): Promise<void> {
  await tx.run("DELETE FROM shells WHERE ns = ?", [nsId]);
  await tx.run("DELETE FROM threads WHERE ns = ?", [nsId]);
  await tx.run("DELETE FROM child_rosters WHERE ns = ?", [nsId]);
  await tx.run("DELETE FROM child_histories WHERE ns = ?", [nsId]);
  await tx.run("DELETE FROM snapshots WHERE ns = ?", [nsId]);
  await tx.run("DELETE FROM project_icons WHERE ns = ?", [nsId]);
}
