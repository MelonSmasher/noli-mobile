import type { ThreadSummary } from "@melonsmasher/noli-contracts";

/** A lifecycle change shown while its command is in flight. */
export interface PendingChange {
  readonly patch: Partial<ThreadSummary>;
  /** The row leaves the inbox (archive, delete). */
  readonly removed: boolean;
}

interface Pending extends PendingChange {
  readonly id: number;
}

type Confirmed =
  /** `issued`: when the command that returned it was issued (see `ticket`). */
  | { readonly kind: "thread"; readonly thread: ThreadSummary; readonly issued: number }
  /** Deleted: hidden until the stream drops it (a deleted thread never comes back). */
  | { readonly kind: "deleted" };

const SEPARATOR = "\u0000";

/**
 * Which server state overlays belong to: the paired machine (instance id)
 * and the server answering for it (`ServerEntry.serverId`). A reset or
 * reinstalled server answers with a new id, so its threads, ids and journal
 * positions never meet the old server's overlays.
 */
export function overlayScope(machineId: string, serverId: string | null): string {
  return `${machineId}${SEPARATOR}${serverId ?? ""}`;
}

function machineOf(scope: string): string {
  return scope.slice(0, scope.indexOf(SEPARATOR));
}

/**
 * What the phone knows about a thread beyond its machine's inbox stream:
 * changes still in flight, and the authoritative rows lifecycle replies
 * returned before the stream caught up (desktop `#threadUpdate` overlays).
 *
 * A reply row wins only while its revision is newer than the stream's row,
 * so a late reply never shows an older value over the stream, and the stream
 * takes over as soon as it has the change. A thread the live stream dropped
 * (archived or deleted elsewhere) is not brought back by the reply of a
 * command issued before that removal was seen: its commit may precede the
 * removal, so the stream's absence is the newer truth.
 *
 * Everything is kept per scope (`overlayScope`: machine + server), so
 * colliding thread ids on two machines never mix, and when a machine answers
 * as a new server its old overlays are dropped and late replies from the
 * old server are ignored.
 */
export class InboxOverlays {
  private readonly pending = new Map<string, Map<string, Pending[]>>();
  private readonly confirmed = new Map<string, Map<string, Confirmed>>();
  /** Thread ids each scope's stream has listed, to notice removals. */
  private readonly listed = new Map<string, Set<string>>();
  /** When each listed thread was seen to leave its scope's live stream. */
  private readonly removed = new Map<string, Map<string, number>>();
  /** Each machine's current scope, as its inbox last reported it. */
  private readonly current = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  /** One sequence for issued commands and observed removals, so they order. */
  private seq = 0;
  private version = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes on every update; a `useSyncExternalStore` snapshot. */
  getVersion = (): number => this.version;

  /** Marks a command as issued now; pass it to `accept` with the command's reply. */
  ticket(): number {
    return ++this.seq;
  }

  /** Shows `change` until `finish` is called with its id (which is also its ticket). */
  begin(scope: string, threadId: string, change: PendingChange): number {
    const id = this.ticket();
    if (this.superseded(scope)) return id;
    const byThread = slot(this.pending, scope);
    byThread.set(threadId, [...(byThread.get(threadId) ?? []), { id, ...change }]);
    this.emit();
    return id;
  }

  /**
   * Ends a pending change. `reply` is the server's row (or `"deleted"`);
   * `null` (failed, stale, unknown) simply reverts to what the stream shows.
   * A reply for a scope the machine has left is dropped.
   */
  finish(
    scope: string,
    threadId: string,
    id: number,
    reply: ThreadSummary | "deleted" | null,
  ): void {
    const byThread = this.pending.get(scope);
    const remaining = (byThread?.get(threadId) ?? []).filter((change) => change.id !== id);
    if (byThread) {
      if (remaining.length) byThread.set(threadId, remaining);
      else byThread.delete(threadId);
      if (byThread.size === 0) this.pending.delete(scope);
    }
    if (!this.superseded(scope)) {
      if (reply === "deleted") {
        slot(this.confirmed, scope).set(threadId, { kind: "deleted" });
      } else if (reply) {
        this.accept(scope, reply, id, false);
      }
    }
    this.emit();
  }

  /**
   * Records an authoritative row the server returned for a command issued at
   * `issued` (e.g. a thread an approval created). Ignored when an older
   * revision, when the live stream dropped the thread after it was issued,
   * or when the machine now answers as another server.
   */
  accept(scope: string, thread: ThreadSummary, issued: number, notify = true): void {
    if (this.superseded(scope) || this.removedAfter(scope, thread.id, issued)) return;
    const byThread = slot(this.confirmed, scope);
    const known = byThread.get(thread.id);
    if (known?.kind === "thread" && known.thread.revision > thread.revision) return;
    byThread.set(thread.id, { kind: "thread", thread, issued });
    if (notify) this.emit();
  }

  /** Thread ids with a reply row but possibly no stream row yet (an unarchived or created thread). */
  confirmedIds(scope: string): readonly string[] {
    const byThread = this.confirmed.get(scope);
    if (!byThread) return [];
    const ids: string[] = [];
    for (const [id, entry] of byThread) if (entry.kind === "thread") ids.push(id);
    return ids;
  }

  isPending(scope: string, threadId: string): boolean {
    return (this.pending.get(scope)?.get(threadId)?.length ?? 0) > 0;
  }

  /**
   * The row to show for `base` (the stream's row, or null when the stream
   * has none); null hides it (archived, deleted, or leaving).
   */
  project(scope: string, threadId: string, base: ThreadSummary | null): ThreadSummary | null {
    let row = base;
    const confirmed = this.confirmed.get(scope)?.get(threadId);
    if (confirmed?.kind === "thread") {
      if (row) {
        if (confirmed.thread.revision > row.revision) row = confirmed.thread;
      } else if (!this.removedAfter(scope, threadId, confirmed.issued)) {
        row = confirmed.thread;
      }
    } else if (confirmed?.kind === "deleted") {
      return null;
    }
    if (!row || row.state === "archived") return null;
    for (const change of this.pending.get(scope)?.get(threadId) ?? []) {
      if (change.removed) return null;
      row = { ...row, ...change.patch };
    }
    return row;
  }

  /**
   * Makes `scope` its machine's current one (dropping a previous server's
   * overlays), notes which threads the stream lists (and which it dropped),
   * drops reply rows the stream has caught up with or that a later removal
   * superseded, and tombstones and archived replies whose row has left the
   * live stream. Call after a machine's inbox changes, not in render.
   */
  prune(scope: string, base: ReadonlyMap<string, ThreadSummary>, live: boolean): void {
    let changed = this.enter(scope);
    let listed = this.listed.get(scope);
    if (!listed) this.listed.set(scope, (listed = new Set()));
    const removed = slot(this.removed, scope);
    if (live) {
      for (const id of listed)
        if (!base.has(id) && !removed.has(id)) removed.set(id, this.ticket());
    }
    for (const id of base.keys()) {
      listed.add(id);
      removed.delete(id);
    }
    const byThread = this.confirmed.get(scope);
    if (byThread) {
      for (const [id, entry] of byThread) {
        const row = base.get(id);
        const gone = live && row === undefined;
        const caughtUp =
          entry.kind === "thread"
            ? row
              ? row.revision >= entry.thread.revision
              : gone &&
                (entry.thread.state === "archived" || this.removedAfter(scope, id, entry.issued))
            : gone;
        if (caughtUp) {
          byThread.delete(id);
          changed = true;
        }
      }
      if (byThread.size === 0) this.confirmed.delete(scope);
    }
    if (changed) this.emit();
  }

  /** Forgets a machine (Forget machine, Clear cache). */
  clear(machineId: string): void {
    this.current.delete(machineId);
    if (this.drop(machineId, null)) this.emit();
  }

  /** Makes `scope` current for its machine; true when an old server's overlays went. */
  private enter(scope: string): boolean {
    const machineId = machineOf(scope);
    if (this.current.get(machineId) === scope) return false;
    this.current.set(machineId, scope);
    return this.drop(machineId, scope);
  }

  /** Removes every scope of `machineId` except `keep`; true when anything shown went. */
  private drop(machineId: string, keep: string | null): boolean {
    let dropped = false;
    for (const map of [this.pending, this.confirmed, this.listed, this.removed]) {
      for (const scope of [...map.keys()]) {
        if (scope !== keep && machineOf(scope) === machineId) {
          map.delete(scope);
          dropped = true;
        }
      }
    }
    return dropped;
  }

  /** The machine answers as another server now: this scope's replies are stale. */
  private superseded(scope: string): boolean {
    const current = this.current.get(machineOf(scope));
    return current !== undefined && current !== scope;
  }

  /** The live stream dropped the thread after a command issued at `issued`. */
  private removedAfter(scope: string, threadId: string, issued: number): boolean {
    const at = this.removed.get(scope)?.get(threadId);
    return at !== undefined && at > issued;
  }

  private emit(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

function slot<V>(map: Map<string, Map<string, V>>, key: string): Map<string, V> {
  let byKey = map.get(key);
  if (!byKey) map.set(key, (byKey = new Map()));
  return byKey;
}

/** The app's one overlay store, shared by Home, Archived threads and the thread screens. */
export const inboxOverlays = new InboxOverlays();
