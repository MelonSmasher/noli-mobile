import type {
  LiveUsage,
  MessageUsage,
  Money,
  Tok,
  UsageTotals,
} from "@melonsmasher/noli-contracts";

/** Coalesces footers mounted in the same frame into one `usage.messages` read. */
const BATCH_MS = 50;

const sameTok = (a: Tok, b: Tok) =>
  a.value === b.value && a.quality === b.quality && a.completeness === b.completeness;
const sameMoney = (a: Money, b: Money) =>
  a.usd === b.usd && a.quality === b.quality && a.completeness === b.completeness;

/** Field-wise equality of two ledger totals (desktop `sameTotals`). */
export function sameTotals(a: UsageTotals, b: UsageTotals): boolean {
  return (
    a.requests === b.requests &&
    a.attempts === b.attempts &&
    a.failures === b.failures &&
    a.ttft_p50_ms === b.ttft_p50_ms &&
    a.latency_p50_ms === b.latency_p50_ms &&
    ((a.interval ?? null) === (b.interval ?? null) ||
      (a.interval != null &&
        b.interval != null &&
        a.interval.resolution === b.interval.resolution &&
        a.interval.start_ms === b.interval.start_ms &&
        a.interval.end_ms === b.interval.end_ms)) &&
    sameTok(a.input, b.input) &&
    sameTok(a.output, b.output) &&
    sameTok(a.cache_read, b.cache_read) &&
    sameTok(a.cache_write, b.cache_write) &&
    sameTok(a.reasoning, b.reasoning) &&
    sameMoney(a.api_charges_usd, b.api_charges_usd) &&
    sameMoney(a.subscription_value_usd, b.subscription_value_usd)
  );
}

/** Threads whose live totals changed between two snapshots, including threads that left. */
export function changedThreads(previous: LiveUsage | null, next: LiveUsage): string[] {
  const before = new Map(previous?.threads.map((thread) => [thread.thread_id, thread.totals]));
  const changed: string[] = [];
  for (const thread of next.threads) {
    const totals = before.get(thread.thread_id);
    if (!totals || !sameTotals(totals, thread.totals)) changed.push(thread.thread_id);
    before.delete(thread.thread_id);
  }
  changed.push(...before.keys());
  return changed;
}

export interface MessageUsageHost {
  /** One `usage.messages` read for a thread's response ids. */
  read(threadId: string, responseIds: string[]): Promise<MessageUsage[]>;
  setTimer(run: () => void, ms: number): unknown;
}

/**
 * Per-message usage for one machine (desktop `MachineGateway.track`): footers
 * subscribe by response id, reads are batched per thread with one request in
 * flight per machine, a live-totals change refetches only mounted rows, and a
 * row leaves the cache with its last subscriber.
 */
export class MessageUsageBatcher {
  readonly #host: MessageUsageHost;
  /** threadId → responseId → subscriber count. */
  readonly #subscribers = new Map<string, Map<string, number>>();
  /** threadId → responseId → row; `null` records that the ledger had none. */
  readonly #cache = new Map<string, Map<string, MessageUsage | null>>();
  readonly #wanted = new Map<string, Set<string>>();
  readonly #listeners = new Set<() => void>();
  #scheduled = false;
  #fetching = false;
  #inflight: { threadId: string; ids: Set<string>; dirty: boolean } | null = null;
  #version = 0;

  constructor(host: MessageUsageHost) {
    this.#host = host;
  }

  /** Bumps whenever a cached row changes (for `useSyncExternalStore`). */
  get version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Cached usage: a row, `null` for "no ledger row", or undefined while unknown. */
  get(threadId: string, responseId: string): MessageUsage | null | undefined {
    return this.#cache.get(threadId)?.get(responseId);
  }

  /** Keep one message's usage loaded while its footer shows; call the result once on unmount. */
  track(threadId: string, responseId: string): () => void {
    let ids = this.#subscribers.get(threadId);
    if (!ids) this.#subscribers.set(threadId, (ids = new Map()));
    const count = ids.get(responseId) ?? 0;
    ids.set(responseId, count + 1);
    if (!count && !this.#cache.get(threadId)?.has(responseId)) this.#want(threadId, responseId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = ids.get(responseId)! - 1;
      if (left) {
        ids.set(responseId, left);
        return;
      }
      ids.delete(responseId);
      if (!ids.size) this.#subscribers.delete(threadId);
      // A row remounted in the same update (windowing, regrouping) keeps its usage.
      queueMicrotask(() => this.#evict(threadId, responseId));
    };
  }

  /** The thread's live totals changed: its mounted rows refetch, keeping their values until answered. */
  liveChanged(threadIds: Iterable<string>): void {
    for (const threadId of threadIds) {
      if (this.#inflight?.threadId === threadId) this.#inflight.dirty = true;
      for (const responseId of this.#subscribers.get(threadId)?.keys() ?? [])
        this.#want(threadId, responseId);
    }
  }

  #subscribed(threadId: string, responseId: string): boolean {
    return this.#subscribers.get(threadId)?.has(responseId) ?? false;
  }

  #evict(threadId: string, responseId: string) {
    if (this.#subscribed(threadId, responseId)) return;
    const wanted = this.#wanted.get(threadId);
    wanted?.delete(responseId);
    if (wanted?.size === 0) this.#wanted.delete(threadId);
    const cached = this.#cache.get(threadId);
    if (!cached?.delete(responseId)) return;
    if (!cached.size) this.#cache.delete(threadId);
    this.#changed();
  }

  #want(threadId: string, responseId: string) {
    const flight = this.#inflight;
    if (flight && !flight.dirty && flight.threadId === threadId && flight.ids.has(responseId))
      return;
    let ids = this.#wanted.get(threadId);
    if (!ids) this.#wanted.set(threadId, (ids = new Set()));
    ids.add(responseId);
    if (this.#fetching || this.#scheduled) return;
    this.#scheduled = true;
    this.#host.setTimer(() => {
      this.#scheduled = false;
      void this.#fetch();
    }, BATCH_MS);
  }

  #changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  async #fetch() {
    this.#fetching = true;
    try {
      while (this.#wanted.size) {
        const [threadId, ids] = this.#wanted.entries().next().value!;
        this.#wanted.delete(threadId);
        const flight = { threadId, ids, dirty: false };
        this.#inflight = flight;
        let rows: MessageUsage[] | null = null;
        try {
          rows = await this.#host.read(threadId, [...ids]);
        } catch {
          // A transport failure is not an answer; `rows` stays null.
        }
        this.#inflight = null;
        if (flight.dirty) {
          // A live update overtook this read: one fresh follow-up for its mounted ids.
          for (const id of ids) if (this.#subscribed(threadId, id)) this.#want(threadId, id);
          continue;
        }
        const found = new Map(rows?.map((row) => [row.response_id, row]));
        let cached = this.#cache.get(threadId);
        let changed = false;
        for (const id of ids) {
          if (!this.#subscribed(threadId, id)) continue;
          const had = cached?.has(id) ?? false;
          const old = cached?.get(id) ?? null;
          let value: MessageUsage | null;
          if (rows === null) {
            // A failed read keeps the last known row; a first miss records null.
            if (had) continue;
            value = null;
          } else {
            // A reply is authoritative; an identical row keeps its object.
            const row = found.get(id) ?? null;
            if (
              had &&
              (row === old ||
                (row &&
                  old &&
                  old.model_label === row.model_label &&
                  old.included === row.included &&
                  sameTotals(old.totals, row.totals)))
            ) {
              continue;
            }
            value = row;
          }
          if (!cached) this.#cache.set(threadId, (cached = new Map()));
          cached.set(id, value);
          changed = true;
        }
        if (changed) this.#changed();
      }
    } finally {
      this.#inflight = null;
      this.#fetching = false;
    }
  }
}
