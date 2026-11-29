import type { ProjectIconAsset } from "@melonsmasher/noli-contracts";

import {
  PROJECT_ICON_BATCH,
  type ProjectIconWrite,
  type SharedProjectIcon,
  type StoredProjectIcon,
} from "../../data";
import { isProjectIconAsset, sameIcon, type IconCheckout } from "./model/icons";

/** Time, injectable so tests drive it. */
export interface IconClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemIconClock: IconClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** `view` while a store read for a badge with nothing to show is in flight. */
export const ICON_PENDING: unique symbol = Symbol("project icon pending");
export type IconView = ProjectIconAsset | null | typeof ICON_PENDING;

/** Desktop's cadence: each checkout's machine is asked at most once a minute. */
export const ICON_REFRESH_MS = 60_000;
/**
 * Icons kept in memory for checkouts no badge shows (a covered inbox, rows
 * scrolled away), least recently shown first out. Their refresh deadlines
 * stay; an evicted icon comes back from the store when shown again.
 */
export const UNOBSERVED_ICONS = 32;
/** Repository fallbacks kept in memory for repositories no badge shows. */
export const UNOBSERVED_FALLBACKS = 16;

/**
 * Where icons come from and go: the phone's store and each project's own
 * machine. Read-only towards the machines (`projects.icon` only).
 */
export interface IconSource {
  online(machineId: string): boolean;
  /**
   * The cache `machineId`'s icons belong to (this phone's identity and the
   * server answering as the machine), null once forgotten. A change retires
   * everything held for the machine.
   */
  namespace(machineId: string): string | null;
  /** Called when the machine list, a connection or a namespace may have changed. */
  subscribeServers(listener: () => void): () => void;
  /** Called after Clear cache committed. */
  subscribeCleared(listener: () => void): () => void;
  /** The app is in the foreground. */
  active(): boolean;
  subscribeActive(listener: () => void): () => void;
  /**
   * Stored observations of up to PROJECT_ICON_BATCH projects of one
   * machine, in one store read, by project id.
   */
  load(
    machineId: string,
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, StoredProjectIcon>>;
  /** The newest stored icon `accept` takes for the repository, on any paired machine. */
  shared(
    machineId: string,
    repositoryKey: string,
    accept: (asset: unknown) => boolean,
  ): Promise<SharedProjectIcon | null>;
  /** `projects.icon` on the project's machine: the asset, or null without one. */
  read(machineId: string, projectId: string): Promise<unknown>;
  save(machineId: string, projectId: string, write: ProjectIconWrite): Promise<void>;
  prune(machineId: string, projectIds: readonly string[]): Promise<void>;
}

interface Entry {
  checkout: IconCheckout;
  /** The checkout's own answer: undefined until known, null for "no icon". */
  own: ProjectIconAsset | null | undefined;
  /** What badges show: the own icon, else the repository's from another checkout. */
  display: ProjectIconAsset | null;
  readonly listeners: Set<() => void>;
  nextCheck: number;
  pending: boolean;
  /** Whether the stored observation was read since the entry was (re)set. */
  storeRead: boolean;
  /** The store read in flight: a refresh compares against what it finds. */
  restoring: Promise<void> | null;
  /** Bumped when the entry's identity or the cache resets; late results of an older one are dropped. */
  generation: number;
  /** When a badge last showed it (a counter): the LRU order of unobserved icons. */
  used: number;
  /** The view badges last heard: they are told only when it changes. */
  view: IconView;
}

interface QueuedLoad {
  readonly entry: Entry;
  readonly generation: number;
  readonly cacheGeneration: number;
  /** The machine's namespace when the read was queued. */
  readonly namespace: string | null | undefined;
  readonly resolve: () => void;
}

interface Fallback {
  readonly asset: ProjectIconAsset | null;
  /** The checkout the icon comes from; null when no checkout has one. */
  readonly supplier: { readonly machineId: string; readonly projectId: string } | null;
  used: number;
}

const keyOf = (machineId: string, projectId: string) => JSON.stringify([machineId, projectId]);
const sameCheckout = (a: IconCheckout, b: { path: string; repositoryKey: string | null }) =>
  a.path === b.path && a.repositoryKey === b.repositoryKey;

/**
 * Project icons for every badge on screen (desktop `ProjectIconCache`,
 * read-only). Each checkout's icon comes from the store first (offline and
 * cold start), then from its machine at most once a minute while a badge
 * shows it and the machine is online. One timer serves every badge; rows
 * only subscribe and read a value, so scrolling does no I/O and no decoding.
 * A checkout without an icon of its own shows the newest icon of the same
 * repository on another checkout (desktop's fleet fallback). Memory holds
 * what badges show plus a bounded number of recently shown icons.
 */
export class ProjectIconCache {
  private readonly entries = new Map<string, Entry>();
  /** The fleet fallback per repository key, with the checkout supplying it. */
  private readonly fleet = new Map<string, Fallback>();
  /** Fallback lookups in flight; a lookup whose token was replaced is dropped. */
  private readonly fleetLoading = new Map<string, symbol>();
  private readonly onlineNow = new Map<string, boolean>();
  /** Each machine's namespace as its entries were read under. */
  private readonly namespaces = new Map<string, string | null>();
  /** Store reads waiting for the end of the current commit, per machine. */
  private readonly loadQueue = new Map<string, Map<string, QueuedLoad>>();
  private loadScheduled = false;
  private passTimer: unknown = null;
  /** Badges subscribed, over every entry. */
  private shown = 0;
  private tick = 0;
  private timer: unknown = null;
  private generation = 0;
  private readonly stops: (() => void)[] = [];

  constructor(
    private readonly source: IconSource,
    private readonly clock: IconClock,
  ) {
    this.stops.push(source.subscribeServers(() => this.serversChanged()));
    this.stops.push(source.subscribeCleared(() => this.reset()));
    this.stops.push(source.subscribeActive(() => this.queuePass()));
  }

  dispose(): void {
    for (const stop of this.stops.splice(0)) stop();
    this.stopTimers();
  }

  /**
   * Every icon held in memory, through entries (own, shown, last view) and
   * fallbacks: what the memory bounds are about.
   */
  retainedAssets(): Set<ProjectIconAsset> {
    const held = new Set<ProjectIconAsset>();
    for (const entry of this.entries.values()) {
      for (const asset of [entry.own, entry.display, entry.view]) {
        if (asset && typeof asset === "object") held.add(asset);
      }
    }
    for (const fallback of this.fleet.values()) if (fallback.asset) held.add(fallback.asset);
    return held;
  }

  /** What a badge for `checkout` shows now; stable until it changes. */
  get(checkout: IconCheckout): ProjectIconAsset | null {
    const entry = this.entries.get(keyOf(checkout.machineId, checkout.projectId));
    return entry && sameCheckout(entry.checkout, checkout) ? entry.display : null;
  }

  /**
   * What a badge shows, or ICON_PENDING while the icon may still come from
   * the store (its own observation or the repository's fallback being read):
   * the badge keeps what it showed instead of passing through its fallback.
   */
  view(checkout: IconCheckout): IconView {
    const entry = this.entries.get(keyOf(checkout.machineId, checkout.projectId));
    return entry && sameCheckout(entry.checkout, checkout) ? this.viewOf(entry) : null;
  }

  private viewOf(entry: Entry): IconView {
    if (entry.display) return entry.display;
    // Not read back yet (evicted, or just created): it may still come from the store.
    if (entry.restoring || !entry.storeRead) return ICON_PENDING;
    const { repositoryKey } = entry.checkout;
    if (!entry.own && repositoryKey && this.fleetLoading.has(repositoryKey)) return ICON_PENDING;
    return null;
  }

  /** A store read started: the view may turn pending, which badges needn't hear (they hold). */
  private pendingStarted(entry: Entry): void {
    entry.view = this.viewOf(entry);
  }

  subscribe(checkout: IconCheckout, listener: () => void): () => void {
    const entry = this.ensure(checkout);
    entry.listeners.add(listener);
    entry.used = ++this.tick;
    this.shown++;
    if (!entry.storeRead && !entry.restoring) {
      entry.restoring = this.restore(entry);
      this.pendingStarted(entry);
    } else this.loadFleet(entry);
    const fallback = checkout.repositoryKey ? this.fleet.get(checkout.repositoryKey) : undefined;
    if (fallback) fallback.used = this.tick;
    this.queuePass();
    this.schedule();
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      entry.listeners.delete(listener);
      entry.used = ++this.tick;
      // No badge left: the timers stop now, not a minute later.
      if (--this.shown === 0) this.stopTimers();
      this.trim();
    };
  }

  /**
   * The machine's full project list arrived: icons of projects it no longer
   * has go from the store and from memory, and fallbacks they supplied are
   * chosen again.
   */
  prune(machineId: string, projectIds: readonly string[]): void {
    const keep = new Set(projectIds);
    for (const [key, entry] of this.entries) {
      if (entry.checkout.machineId !== machineId || keep.has(entry.checkout.projectId)) continue;
      if (entry.listeners.size > 0) continue;
      this.forget(entry);
      this.entries.delete(key);
    }
    const cacheGeneration = this.generation;
    void this.source
      .prune(machineId, projectIds)
      .catch(() => undefined)
      .then(() => {
        if (this.generation !== cacheGeneration) return;
        for (const [repositoryKey, fallback] of [...this.fleet]) {
          const supplier = fallback.supplier;
          if (supplier?.machineId === machineId && !keep.has(supplier.projectId)) {
            this.invalidateFallback(repositoryKey);
          }
        }
      });
  }

  private ensure(checkout: IconCheckout): Entry {
    const { machineId, projectId } = checkout;
    if (!this.namespaces.has(machineId)) {
      this.namespaces.set(machineId, this.source.namespace(machineId));
    }
    const key = keyOf(machineId, projectId);
    let entry = this.entries.get(key);
    if (entry && sameCheckout(entry.checkout, checkout)) {
      entry.checkout = checkout;
      return entry;
    }
    if (entry) {
      // The project id moved to another checkout: its previous image isn't this one's.
      entry.checkout = checkout;
      entry.nextCheck = 0;
      this.forget(entry);
      this.recompute(entry);
    } else {
      entry = {
        checkout,
        own: undefined,
        display: null,
        listeners: new Set(),
        nextCheck: 0,
        pending: false,
        storeRead: false,
        restoring: null,
        generation: 0,
        used: 0,
        view: null,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /**
   * Whether work begun for `entry` still applies: the entry is still the
   * cache's for its checkout, not reset, and its machine's namespace is the
   * one the work began under.
   */
  private current(
    entry: Entry,
    generation: number,
    cacheGeneration: number,
    namespace: string | null | undefined,
  ): boolean {
    const { machineId, projectId } = entry.checkout;
    return (
      entry.generation === generation &&
      this.generation === cacheGeneration &&
      this.entries.get(keyOf(machineId, projectId)) === entry &&
      this.namespaces.get(machineId) === namespace
    );
  }

  /** Drops what the entry knows of its icon (not its refresh deadline); late results are dropped. */
  private forget(entry: Entry): void {
    entry.own = undefined;
    entry.pending = false;
    entry.storeRead = false;
    entry.restoring = null;
    entry.generation++;
  }

  /** The stored observation, then the repository's fallback while there is no own icon. */
  private restore(entry: Entry): Promise<void> {
    const { machineId } = entry.checkout;
    let queue = this.loadQueue.get(machineId);
    if (!queue) {
      queue = new Map();
      this.loadQueue.set(machineId, queue);
    }
    const key = keyOf(machineId, entry.checkout.projectId);
    // A newer read of the same entry replaces a queued one; whoever waited on it goes on.
    queue.get(key)?.resolve();
    return new Promise<void>((resolve) => {
      queue.set(key, {
        entry,
        generation: entry.generation,
        cacheGeneration: this.generation,
        namespace: this.namespaces.get(machineId),
        resolve,
      });
      if (this.loadScheduled) return;
      this.loadScheduled = true;
      // Every badge mounted in the same commit (a list's new rows) shares one read.
      queueMicrotask(() => this.flushLoads());
    });
  }

  /** One store read per machine and PROJECT_ICON_BATCH queued checkouts. */
  private flushLoads(): void {
    this.loadScheduled = false;
    for (const [machineId, queue] of [...this.loadQueue]) {
      this.loadQueue.delete(machineId);
      const queued = [...queue.values()];
      for (let start = 0; start < queued.length; start += PROJECT_ICON_BATCH) {
        const batch = queued.slice(start, start + PROJECT_ICON_BATCH);
        void this.source
          .load(
            machineId,
            batch.map((item) => item.entry.checkout.projectId),
          )
          .catch(() => new Map<string, StoredProjectIcon>())
          .then((records) => {
            for (const item of batch) {
              this.restored(item, records.get(item.entry.checkout.projectId) ?? null);
              item.resolve();
            }
          });
      }
    }
  }

  private restored(item: QueuedLoad, record: StoredProjectIcon | null): void {
    const { entry, generation, cacheGeneration, namespace } = item;
    const { checkout } = entry;
    if (!this.current(entry, generation, cacheGeneration, namespace)) return;
    entry.restoring = null;
    entry.storeRead = true;
    if (entry.own === undefined && record && sameCheckout(checkout, record)) {
      if (record.asset === null) entry.own = null;
      else if (isProjectIconAsset(record.asset)) entry.own = record.asset;
    }
    this.loadFleet(entry);
    this.recompute(entry);
    if (entry.listeners.size === 0) this.trim();
  }

  private loadFleet(entry: Entry): void {
    const { repositoryKey, machineId } = entry.checkout;
    if (entry.own || !repositoryKey) return;
    if (this.fleet.has(repositoryKey) || this.fleetLoading.has(repositoryKey)) return;
    const token = Symbol(repositoryKey);
    this.fleetLoading.set(repositoryKey, token);
    for (const other of this.entries.values()) {
      if (other.checkout.repositoryKey === repositoryKey) this.pendingStarted(other);
    }
    void this.source
      .shared(machineId, repositoryKey, isProjectIconAsset)
      .catch(() => null)
      .then((record) => {
        if (this.fleetLoading.get(repositoryKey) !== token) return;
        this.fleetLoading.delete(repositoryKey);
        const valid = record && isProjectIconAsset(record.asset) ? record : null;
        // The supplier's machine is watched like the badges' own: forgetting it retires the fallback.
        if (valid && !this.namespaces.has(valid.machineId)) {
          this.namespaces.set(valid.machineId, this.source.namespace(valid.machineId));
        }
        this.fleet.set(repositoryKey, {
          asset: valid ? (valid.asset as ProjectIconAsset) : null,
          supplier: valid ? { machineId: valid.machineId, projectId: valid.projectId } : null,
          used: ++this.tick,
        });
        this.recomputeRepository(repositoryKey);
        this.trim();
      });
  }

  /** The repository's fallback no longer holds: drop it and look again for the badges showing it. */
  private invalidateFallback(repositoryKey: string): void {
    this.fleet.delete(repositoryKey);
    this.fleetLoading.delete(repositoryKey);
    this.recomputeRepository(repositoryKey);
    for (const entry of this.entries.values()) {
      if (entry.checkout.repositoryKey === repositoryKey && entry.listeners.size > 0) {
        this.loadFleet(entry);
      }
    }
  }

  private recompute(entry: Entry): void {
    const shared = entry.checkout.repositoryKey
      ? (this.fleet.get(entry.checkout.repositoryKey)?.asset ?? null)
      : null;
    const next = entry.own ?? shared;
    // Same image, same reference: memoized badges don't re-render.
    if (!sameIcon(next, entry.display)) entry.display = next;
    const view = this.viewOf(entry);
    if (view === entry.view) return;
    entry.view = view;
    for (const listener of [...entry.listeners]) listener();
  }

  private recomputeRepository(repositoryKey: string): void {
    for (const entry of this.entries.values()) {
      if (entry.checkout.repositoryKey === repositoryKey) this.recompute(entry);
    }
  }

  /**
   * Bounds memory: beyond UNOBSERVED_ICONS unshown icons and
   * UNOBSERVED_FALLBACKS unshown repository fallbacks, the least recently
   * shown go (their refresh deadlines stay).
   */
  private trim(): void {
    const idle = [...this.entries.values()]
      .filter((entry) => entry.listeners.size === 0 && (entry.own || entry.display))
      .sort((a, b) => a.used - b.used);
    for (const entry of idle.slice(0, Math.max(0, idle.length - UNOBSERVED_ICONS))) {
      this.forget(entry);
      entry.display = null;
      // Nothing may keep the evicted image: the view is pending (no badge listens to hear it).
      this.pendingStarted(entry);
    }
    const shownRepositories = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.listeners.size > 0 && entry.checkout.repositoryKey) {
        shownRepositories.add(entry.checkout.repositoryKey);
      }
    }
    const idleFallbacks = [...this.fleet]
      .filter(
        ([repositoryKey, fallback]) => fallback.asset && !shownRepositories.has(repositoryKey),
      )
      .sort((a, b) => a[1].used - b[1].used);
    for (const [repositoryKey] of idleFallbacks.slice(
      0,
      Math.max(0, idleFallbacks.length - UNOBSERVED_FALLBACKS),
    )) {
      this.fleet.delete(repositoryKey);
      this.recomputeRepository(repositoryKey);
    }
  }

  private queuePass(): void {
    if (this.passTimer !== null || this.shown === 0) return;
    // After the commit that mounted the badges, never inside it.
    this.passTimer = this.clock.setTimeout(() => {
      this.passTimer = null;
      this.pass();
    }, 0);
  }

  /** Asks each shown checkout's machine whose minute is up. */
  private pass(): void {
    if (!this.source.active()) return;
    const now = this.clock.now();
    for (const entry of this.entries.values()) {
      const { checkout } = entry;
      if (entry.listeners.size === 0 || entry.pending || checkout.cloning) continue;
      if (entry.nextCheck > now || !this.source.online(checkout.machineId)) continue;
      void this.refresh(entry);
    }
  }

  private async refresh(entry: Entry): Promise<void> {
    const { checkout } = entry;
    const generation = entry.generation;
    const cacheGeneration = this.generation;
    const namespace = this.namespaces.get(checkout.machineId);
    const current = () => this.current(entry, generation, cacheGeneration, namespace);
    entry.pending = true;
    if (entry.restoring) await entry.restoring;
    if (!current()) return;
    let answer: ProjectIconAsset | null;
    try {
      const value = await this.source.read(checkout.machineId, checkout.projectId);
      // Validated before it is shown or stored: native decoders see only real PNGs.
      if (value !== null && !isProjectIconAsset(value)) throw new Error("Invalid project icon.");
      answer = value;
    } catch {
      // A failed read keeps the last observation; the next minute (or reconnect) asks again.
      if (entry.generation === generation) {
        entry.pending = false;
        entry.nextCheck = this.clock.now() + ICON_REFRESH_MS;
      }
      return;
    }
    if (!current()) return;
    entry.pending = false;
    entry.nextCheck = this.clock.now() + ICON_REFRESH_MS;
    const previous = entry.own;
    if (previous !== undefined && sameIcon(previous, answer)) return;
    entry.own = answer;
    await this.source
      .save(checkout.machineId, checkout.projectId, {
        path: checkout.path,
        repositoryKey: checkout.repositoryKey,
        sourceHash: answer?.source_hash ?? null,
        asset: answer,
      })
      .catch(() => undefined);
    if (!current()) return;
    const { repositoryKey } = checkout;
    if (!repositoryKey) {
      this.recompute(entry);
      return;
    }
    const supplier = this.fleet.get(repositoryKey)?.supplier;
    const supplies =
      supplier?.machineId === checkout.machineId && supplier.projectId === checkout.projectId;
    if (answer) {
      this.fleet.set(repositoryKey, {
        asset: answer,
        supplier: { machineId: checkout.machineId, projectId: checkout.projectId },
        used: ++this.tick,
      });
      this.fleetLoading.delete(repositoryKey);
      this.recomputeRepository(repositoryKey);
    } else if (supplies) {
      // The fallback was this checkout's icon, now gone: find the next newest.
      this.invalidateFallback(repositoryKey);
    } else this.recomputeRepository(repositoryKey);
  }

  /**
   * The machine list changed. A forgotten machine, a replaced server or a
   * new phone identity retires what was read under the old namespace; a
   * machine that comes online is asked at once (desktop resets on reconnect).
   */
  private serversChanged(): void {
    for (const [machineId, namespace] of [...this.namespaces]) {
      const current = this.source.namespace(machineId);
      if (current === namespace) continue;
      // The new namespace first: reads the retirement starts belong to it.
      if (current === null) this.namespaces.delete(machineId);
      else this.namespaces.set(machineId, current);
      this.retireMachine(machineId);
    }
    let changed = false;
    const machines = new Set([...this.entries.values()].map((entry) => entry.checkout.machineId));
    for (const machineId of machines) {
      const online = this.source.online(machineId);
      if (online && this.onlineNow.get(machineId) !== true) {
        for (const entry of this.entries.values()) {
          if (entry.checkout.machineId === machineId) entry.nextCheck = 0;
        }
        changed = true;
      }
      this.onlineNow.set(machineId, online);
    }
    if (changed) this.queuePass();
  }

  private retireMachine(machineId: string): void {
    for (const [key, entry] of [...this.entries]) {
      if (entry.checkout.machineId !== machineId) continue;
      // Invalidated before it goes: a store read or refresh still in flight for it is dropped.
      this.forget(entry);
      if (entry.listeners.size === 0) {
        this.entries.delete(key);
        continue;
      }
      entry.nextCheck = 0;
      entry.restoring = this.restore(entry);
      this.recompute(entry);
    }
    for (const [repositoryKey, fallback] of [...this.fleet]) {
      if (fallback.supplier?.machineId === machineId) this.invalidateFallback(repositoryKey);
    }
    this.queuePass();
  }

  /** Clear cache: nothing stored is shown any more; machines are asked again. */
  private reset(): void {
    this.generation++;
    this.fleet.clear();
    this.fleetLoading.clear();
    for (const entry of this.entries.values()) {
      entry.nextCheck = 0;
      this.forget(entry);
      // The store is empty now: nothing to read back.
      entry.storeRead = true;
      this.recompute(entry);
    }
    this.queuePass();
  }

  private stopTimers(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    if (this.passTimer !== null) this.clock.clearTimeout(this.passTimer);
    this.timer = null;
    this.passTimer = null;
  }

  /** One timer for every badge, while any is shown. */
  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      if (this.shown === 0) return;
      this.pass();
      this.schedule();
    }, ICON_REFRESH_MS);
  }
}
