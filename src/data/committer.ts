import type { CacheChange, CacheStore, CommitReceipt } from "../storage/cache-store";

/**
 * One cache write: the read model to commit, produced when the batch is
 * written (so it is the newest state), and what to do once it is durable.
 * `null` writes nothing (the stream has nothing new to commit).
 */
export interface CommitWork {
  readonly change: CacheChange | null;
  readonly committed?: (receipt: CommitReceipt) => void;
}

/**
 * Gathers the cache writes of one facade batch into one SQLite transaction.
 * Stream handlers `add` work while the router hands them a batch's
 * envelopes (synchronously); the commit starts once that loop has yielded,
 * and every handler gets the same promise, which the router awaits before
 * acknowledging the batch. Commits run one at a time, in order.
 */
export class BatchCommitter {
  private works: (() => Promise<CommitWork> | CommitWork)[] = [];
  private batch: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cache: CacheStore,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  /** Queues `work` into the batch being gathered; resolves once that batch is committed. */
  add(work: () => Promise<CommitWork> | CommitWork): Promise<void> {
    this.works.push(work);
    if (this.batch) return this.batch;
    // Starts after the current synchronous delivery loop (a microtask).
    const batch = this.tail.then(
      () => this.commit(),
      () => this.commit(),
    );
    this.batch = batch;
    this.tail = batch.catch(() => undefined);
    return batch;
  }

  /** Waits for every queued and executing commit, including ones queued meanwhile. */
  async idle(): Promise<void> {
    for (;;) {
      const tail = this.tail;
      await tail;
      if (this.tail === tail && !this.batch) return;
    }
  }

  private async commit(): Promise<void> {
    const works = this.works;
    this.works = [];
    this.batch = null;
    const done: CommitWork[] = [];
    for (const work of works) done.push(await work());
    const changes = done.flatMap((work) => (work.change ? [work.change] : []));
    if (changes.length === 0) return;
    let receipt: CommitReceipt;
    try {
      receipt = await this.cache.commit(changes);
    } catch (error) {
      this.onError(error);
      throw error;
    }
    for (const work of done) work.committed?.(receipt);
  }
}
