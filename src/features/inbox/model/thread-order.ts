import type { ThreadActivity } from "@melonsmasher/noli-contracts";

interface Orderable {
  readonly key: string;
  readonly thread: { readonly activity: ThreadActivity; readonly last_activity_ms: number };
}

interface Position {
  readonly working: boolean;
  readonly activityMs: number;
  readonly recency: number;
}

export function isWorking(activity: ThreadActivity): boolean {
  return activity === "running" || activity === "starting";
}

/**
 * The Active shelf's order (desktop `app/src/lib/thread-order.ts`): threads
 * that need the user sit above starting/running ones; within each group the
 * most recent transition this session comes first, then submission time.
 * Rows from a first snapshot or the cache keep their submission order; only
 * a later change (work starting or stopping, new activity) moves a row, so
 * opening a thread never reorders the list.
 */
export class ThreadOrder {
  private readonly positions = new Map<string, Position>();
  private readonly liveMachines = new Set<string>();
  private next = 0;

  /**
   * Whether this pass over a machine's rows is initial. A machine's cached
   * list and its first live list are; after that, a row the order has not
   * seen is a new thread (created, or unarchived elsewhere) and moves up.
   */
  beginMachine(machineId: string, live: boolean): boolean {
    const initial = !this.liveMachines.has(machineId);
    if (live) this.liveMachines.add(machineId);
    return initial;
  }

  /** Records a row; true when it moved. `initial` rows (snapshot, cache) never jump. */
  observe(row: Orderable, initial: boolean): boolean {
    const working = isWorking(row.thread.activity);
    const activityMs = row.thread.last_activity_ms;
    const previous = this.positions.get(row.key);
    if (previous && previous.working === working && previous.activityMs === activityMs) {
      return false;
    }
    const changed = previous
      ? previous.working !== working || activityMs > previous.activityMs
      : !initial;
    this.positions.set(row.key, {
      working,
      activityMs,
      recency: changed ? ++this.next : (previous?.recency ?? 0),
    });
    return changed;
  }

  remove(key: string): void {
    this.positions.delete(key);
  }

  /** Keys this order still tracks, for pruning rows that left every inbox. */
  keys(): IterableIterator<string> {
    return this.positions.keys();
  }

  sort<T extends Orderable>(rows: readonly T[]): T[] {
    const recency = (key: string) => this.positions.get(key)?.recency ?? 0;
    return [...rows].sort(
      (a, b) =>
        Number(isWorking(a.thread.activity)) - Number(isWorking(b.thread.activity)) ||
        recency(b.key) - recency(a.key) ||
        b.thread.last_activity_ms - a.thread.last_activity_ms ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
  }
}
