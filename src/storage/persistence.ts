import {
  changeKey,
  mergeChanges,
  type CacheChange,
  type CacheStore,
  type CommitReceipt,
} from "./cache-store";
import type { NamespaceHandle } from "./context";
import type { ShellView, ThreadState } from "./read-models";

/** Timer functions, injectable so tests drive time. */
export interface Scheduler {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemScheduler: Scheduler = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface SlidingQueueOptions<K, V> {
  /** Wait after the first change before writing, so a burst becomes one write. */
  readonly delayMs: number;
  /** Quiet time after each write before the next one. */
  readonly cooldownMs: number;
  readonly persist: (batch: ReadonlyMap<K, V>) => Promise<void>;
  readonly scheduler?: Scheduler;
  /** A write failed; its values stay pending (unless superseded or cancelled) and are retried. */
  readonly onError?: (error: unknown) => void;
  /**
   * Folds a newer value of a key into an older one (default: the newer
   * wins). Applied when a pending value is replaced and when a failed write's
   * value meets a newer one, so obligations of the older value survive.
   */
  readonly merge?: (older: V, newer: V) => V;
}

/**
 * Latest-only persistence (T3 `packages/client-runtime/src/state/cachePersistence.ts`,
 * MIT): a key holds only its newest pending value, so superseded snapshots
 * are never written. The first change waits `delayMs`; then everything
 * pending is written in one `persist` call, and the next write waits for
 * `cooldownMs` after it. This is not a debounce: steady changes are written
 * every `cooldownMs` rather than postponed forever. `flush` writes now (app
 * backgrounded or torn down).
 *
 * Unlike T3, the delay also applies after an idle cooldown, so a draft queue
 * (cooldown 0) writes at most every `delayMs` while typing.
 */
export class SlidingQueue<K, V> {
  private pending = new Map<K, V>();
  private firstPendingAt: number | null = null;
  private lastWriteEnd = Number.NEGATIVE_INFINITY;
  private timer: unknown = null;
  private writing: Promise<void> | null = null;
  /** The batch being written, and the keys of it cancelled since it started. */
  private inFlight: ReadonlyMap<K, V> | null = null;
  private readonly cancelled = new Set<K>();
  private readonly scheduler: Scheduler;

  constructor(private readonly options: SlidingQueueOptions<K, V>) {
    this.scheduler = options.scheduler ?? systemScheduler;
  }

  /** Values waiting to be written. */
  get size(): number {
    return this.pending.size;
  }

  set(key: K, value: V): void {
    const older = this.pending.get(key);
    const merge = this.options.merge;
    this.pending.set(key, older !== undefined && merge ? merge(older, value) : value);
    this.firstPendingAt ??= this.scheduler.now();
    this.schedule();
  }

  /**
   * Drops the value for `key`: it must not be written any more, not even by a
   * retry of a write in flight now.
   */
  delete(key: K): void {
    this.deleteWhere((candidate) => candidate === key);
  }

  /** Drops pending and in-flight values for which `match` holds (see `delete`). */
  deleteWhere(match: (key: K, value: V) => boolean): void {
    for (const [key, value] of this.pending) if (match(key, value)) this.pending.delete(key);
    for (const [key, value] of this.inFlight ?? []) if (match(key, value)) this.cancelled.add(key);
    if (this.pending.size === 0) this.firstPendingAt = null;
  }

  /** Writes everything pending now and waits for it; rejects if the write fails. */
  async flush(): Promise<void> {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.writing) await this.writing.catch(() => undefined);
    if (this.pending.size === 0) return;
    const failure = await this.write();
    if (failure !== null) throw failure.error;
  }

  private schedule(): void {
    if (this.writing || this.timer !== null || this.firstPendingAt === null) return;
    const due = Math.max(
      this.firstPendingAt + this.options.delayMs,
      this.lastWriteEnd + this.options.cooldownMs,
    );
    this.timer = this.scheduler.setTimeout(
      () => {
        this.timer = null;
        void this.write().then((failure) => {
          if (failure !== null) this.options.onError?.(failure.error);
        });
      },
      Math.max(0, due - this.scheduler.now()),
    );
  }

  /** Writes the pending batch; resolves with the failure, if any. */
  private async write(): Promise<{ error: unknown } | null> {
    if (this.writing || this.pending.size === 0) return null;
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = this.pending;
    this.pending = new Map();
    this.firstPendingAt = null;
    this.inFlight = batch;
    let failure: { error: unknown } | null = null;
    const writing = this.options.persist(batch).catch((error: unknown) => {
      failure = { error };
      // Keep what failed, except what was cancelled meanwhile, folded under
      // anything newer.
      const newer = this.pending;
      const merge = this.options.merge;
      this.pending = new Map();
      for (const [key, value] of batch) {
        if (!this.cancelled.has(key)) this.pending.set(key, value);
      }
      for (const [key, value] of newer) {
        const older = this.pending.get(key);
        this.pending.set(key, older !== undefined && merge ? merge(older, value) : value);
      }
      if (this.pending.size > 0) this.firstPendingAt ??= this.scheduler.now();
    });
    this.writing = writing;
    await writing;
    this.writing = null;
    this.inFlight = null;
    this.cancelled.clear();
    this.lastWriteEnd = this.scheduler.now();
    this.schedule();
    return failure;
  }
}

/** T3's cadence: 500 ms after the first change, then at most every 10 s. */
export const CACHE_DELAY_MS = 500;
export const CACHE_COOLDOWN_MS = 10_000;

export interface CachePersistenceOptions {
  readonly scheduler?: Scheduler;
  readonly delayMs?: number;
  readonly cooldownMs?: number;
  /**
   * The acknowledge boundary: called after a commit with the positions now
   * durable. Hand them on (to the client checkpoint hook) only from
   * here; a delivery that has not reached a receipt is not committed.
   */
  readonly onCommitted?: (receipt: CommitReceipt) => void;
  readonly onError?: (error: unknown) => void;
}

/**
 * Queues read models for `CacheStore.commit` on the sliding cadence: the
 * latest shell per server and the latest state per thread, written together
 * in one transaction per cycle.
 */
export class CachePersistence {
  private readonly queue: SlidingQueue<string, CacheChange>;

  constructor(
    private readonly store: CacheStore,
    options: CachePersistenceOptions = {},
  ) {
    this.queue = new SlidingQueue({
      delayMs: options.delayMs ?? CACHE_DELAY_MS,
      cooldownMs: options.cooldownMs ?? CACHE_COOLDOWN_MS,
      scheduler: options.scheduler,
      onError: options.onError,
      // Deletions a shell reported stay owed until a commit carries them, even
      // across failed writes and newer shells.
      merge: mergeChanges,
      persist: async (batch) => {
        const receipt = await this.store.commit([...batch.values()]);
        options.onCommitted?.(receipt);
      },
    });
  }

  get pending(): number {
    return this.queue.size;
  }

  shell(ns: NamespaceHandle, view: ShellView, deletedThreads: readonly string[] = []): void {
    for (const threadId of deletedThreads) {
      this.queue.delete(changeKey({ kind: "thread", ns, threadId, state: null }));
    }
    this.add({ kind: "shell", ns, view, deletedThreads });
  }

  thread(ns: NamespaceHandle, threadId: string, state: ThreadState): void {
    if (state === null) return;
    this.add({ kind: "thread", ns, threadId, state });
  }

  childRoster(change: Extract<CacheChange, { kind: "child_roster" }>): void {
    this.add(change);
  }

  childHistory(change: Extract<CacheChange, { kind: "child_history" }>): void {
    this.add(change);
  }

  private add(change: CacheChange): void {
    this.queue.set(changeKey(change), change);
  }

  /** Drops pending writes for a namespace that was cleared, forgotten or retired. */
  discard(nsId: number): void {
    this.queue.deleteWhere((_, change) => change.ns.id === nsId);
  }

  flush(): Promise<void> {
    return this.queue.flush();
  }
}
