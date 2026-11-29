import type {
  GatewayItem,
  LiveEvent,
  ServerInfo,
  StreamRequest,
  ThreadItem,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import { observeProgress } from "@melonsmasher/noli-presentation/timeline";

import {
  ClientError,
  MeshError,
  type FacadeClient,
  type OpenStreamOptions,
  type StreamCheckpoint,
  type StreamEnvelope,
  type StreamHandle,
} from "../../modules/noli-runtime";
import type { CommitReceipt } from "../storage/cache-store";
import type { NamespaceHandle } from "../storage/context";
import { toPosition } from "../storage/position";
import {
  applyShellItems,
  applyThreadItems,
  EMPTY_SHELL,
  mergeHistory,
  type ShellView,
  type ThreadState,
  type ThreadView,
} from "../storage/read-models";
import type { Storage } from "../storage/storage";
import type { BatchCommitter } from "./committer";
import {
  applyLiveEvent,
  applyLiveState,
  emptyLive,
  observeItem,
  type LiveView,
} from "./live-state";
import { Observable, type Clock } from "./observable";
import type {
  DataSource,
  GatewayState,
  InboxState,
  Liveness,
  ServerConnection,
  ServerInfoState,
  ThreadWindowState,
  UiErrorLike,
} from "./types";

/** Bounds of the live data layer. */
export interface DataLimits {
  /** How long a released stream keeps its state and resume point (T3's idle cache). */
  readonly idleMs: number;
  /** Streams open at once per server: shell, threads, latest-state and escape-hatch streams. */
  readonly streamsPerServer: number;
  /** Rows a thread shows first and adds per `loadEarlier` (cold-open window). */
  readonly pageRows: number;
  /** Wait before reopening a stream whose open failed while its machine stays connected. */
  readonly retryMs: number;
}

export const DEFAULT_DATA_LIMITS: DataLimits = {
  idleMs: 5 * 60 * 1000,
  streamsPerServer: 6,
  pageRows: 75,
  retryMs: 5000,
};

export function toUiError(error: unknown): UiErrorLike {
  if (error instanceof ClientError) return error.error;
  if (error instanceof MeshError) {
    return {
      class: error.code === "cancelled" ? "cancelled" : "unavailable",
      code: error.code,
      message: error.message,
    };
  }
  return {
    class: "internal",
    code: "internal",
    message: error instanceof Error ? error.message : String(error),
  };
}

export interface SessionContext {
  readonly client: FacadeClient;
  readonly storage: Storage;
  readonly clock: Clock;
  readonly committer: BatchCommitter;
  readonly limits: DataLimits;
  readonly appIdentity: string;
  /** The session bound a namespace (connected, or the server changed): settle its operations. */
  readonly onBound: (session: ServerSession) => void;
  /** A shared stream was made or dropped (passive views look for theirs again). */
  readonly onSlotsChanged: () => void;
  readonly onError: (error: unknown) => void;
}

type SlotStatus = "closed" | "opening" | "open";

/**
 * One stream of a server, shared by every screen that subscribes to it. It
 * opens while subscribed (within the server's cap), closes on the last
 * release and keeps its state and resume point for the idle period, so a
 * screen coming back within it resumes without a snapshot.
 */
export abstract class Slot {
  refs = 0;
  status: SlotStatus = "closed";
  /** Order of the latest acquisition: newer subscriptions win the cap. */
  acquired = 0;
  failedAt: number | null = null;
  /** Why the latest open failed, as the facade said it. */
  openError: unknown = null;
  private handle: StreamHandle | null = null;
  private attempt = 0;

  constructor(
    readonly session: ServerSession,
    readonly key: string,
    /** Whether the cap may close it to make room (it can resume by itself). */
    readonly parkable: boolean,
  ) {}

  abstract request(): StreamRequest;
  /** Loads what the cache holds (once per memory lifetime). */
  prepare(): Promise<void> {
    return Promise.resolve();
  }
  /** Where to resume: the applied checkpoint in memory, a committed one from SQLite, or null. */
  resumeFrom(): StreamCheckpoint | null {
    return null;
  }
  abstract envelope(envelope: StreamEnvelope): void | Promise<void>;
  abstract setLiveness(liveness: Liveness, error?: UiErrorLike | null): void;
  /** Drops state held for the server (it changed, or the cache was cleared). */
  reset(): void {}
  /** The slot leaves the session (idle expiry, forget). */
  dispose(): void {}

  /** Opens the stream; superseded by any later open or close. */
  async open(): Promise<void> {
    const attempt = ++this.attempt;
    this.status = "opening";
    this.openError = null;
    this.setLiveness("connecting");
    const session = this.session;
    try {
      await this.prepare();
      if (attempt !== this.attempt) return;
      const options: OpenStreamOptions = {
        from: this.resumeFrom(),
        onEnvelope: (envelope) => (attempt === this.attempt ? this.envelope(envelope) : undefined),
        onStopped: (error) => {
          if (attempt !== this.attempt) return;
          this.handle = null;
          this.status = "closed";
          this.streamStopped(error);
        },
      };
      const handle = await session.context.client.streams.open(
        session.machineId,
        this.request(),
        options,
      );
      if (attempt !== this.attempt) {
        void handle.close().catch(() => undefined);
        return;
      }
      this.handle = handle;
      this.status = "open";
      this.failedAt = null;
    } catch (error) {
      if (attempt !== this.attempt) return;
      this.status = "closed";
      this.failedAt = session.context.clock.now();
      this.openError = error;
      this.setLiveness(session.online ? "failed" : "offline", toUiError(error));
      session.retryLater();
    }
  }

  /** The client stopped delivering this stream: open it again when it can. */
  protected streamStopped(_error: MeshError): void {
    this.setLiveness(this.session.online ? "connecting" : "offline");
    this.session.fill();
  }

  /** Closes the stream (state stays). */
  close(): void {
    this.attempt++;
    const handle = this.handle;
    this.handle = null;
    this.status = "closed";
    if (handle) void handle.close().catch(() => undefined);
  }

  /** Reopens from the current resume point (after an overflow). */
  reopen(): void {
    this.close();
    this.session.fill();
  }

  /** Common handling of `interrupted` and `ended`; true when the event was one of them. */
  protected stopped(envelope: StreamEnvelope): boolean {
    const event = envelope.event;
    if (event.kind === "interrupted") {
      // The facade reopens the stream itself once the machine reconnects.
      this.setLiveness("offline");
      return true;
    }
    if (event.kind !== "ended") return false;
    this.handle = null;
    this.status = "closed";
    this.attempt++;
    switch (event.end.reason) {
      case "overflow":
        // Fell too far behind: resume from where this slot is.
        this.session.fill();
        break;
      case "completed":
        this.setLiveness("ended");
        break;
      case "cancelled":
        this.setLiveness(this.refs > 0 ? "connecting" : "idle");
        if (this.refs > 0) this.session.retryLater();
        break;
      case "failed":
        this.failedAt = this.session.context.clock.now();
        this.setLiveness("failed", event.end.error);
        this.session.retryLater();
        break;
    }
    return true;
  }
}

/**
 * Whether an envelope belongs to the server the session follows. One of a
 * server already superseded (a late envelope racing the machines
 * snapshot) is dropped and never rebinds storage backwards. One of a new
 * server switches the session to it, which closes every attempt of the
 * old one, this one included: the envelope is dropped too, and the
 * reopened stream starts with a snapshot of the new server.
 */
function followed(checkpoint: StreamCheckpoint | null, session: ServerSession): boolean {
  if (!checkpoint) return true;
  if (session.superseded.has(checkpoint.server_id)) return false;
  if (session.serverId !== null && checkpoint.server_id !== session.serverId) {
    session.serverChanged(checkpoint.server_id);
    return false;
  }
  return true;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** A machine's shell stream: projects and inbox threads, cached per server. */
export class ShellSlot extends Slot {
  readonly state: Observable<InboxState>;
  private view: ShellView | null = null;
  private applied: StreamCheckpoint | null = null;
  /** The newest checkpoint committed to SQLite (or loaded from it). */
  private committedPoint: StreamCheckpoint | null = null;
  private cached: StreamCheckpoint | null = null;
  private loaded: Promise<void> | null = null;
  /** Threads the shell reported deleted, owed to the cache until a commit carries them. */
  private deleted: string[] = [];
  private source: DataSource = "none";
  private liveness: Liveness = "idle";
  private error: UiErrorLike | null = null;
  private savedMs: number | null = null;

  constructor(session: ServerSession) {
    super(session, "shell", true);
    this.state = new Observable<InboxState>(
      {
        source: "none",
        liveness: "idle",
        projects: [],
        threads: [],
        savedMs: null,
        error: null,
      },
      session.context.clock,
    );
  }

  request(): StreamRequest {
    return { stream: "shell", after: null };
  }

  override prepare(): Promise<void> {
    this.loaded ??= (async () => {
      const ns = this.session.ns;
      if (!ns || this.view) return;
      const cached = await this.session.context.storage.cache.loadShell(ns);
      if (!cached || this.view || this.session.ns !== ns) return;
      this.view = cached.view;
      this.savedMs = cached.savedMs;
      this.source = "cache";
      this.cached =
        cached.view.position === null
          ? null
          : { server_id: ns.serverId, after: cached.view.position };
      this.committedPoint = this.cached;
      this.publish();
    })().catch((error: unknown) => this.session.context.onError(error));
    return this.loaded;
  }

  override resumeFrom(): StreamCheckpoint | null {
    const serverId = this.session.serverId;
    if (this.applied && this.applied.server_id === serverId) return this.applied;
    if (this.session.expired.has(this.key)) return null;
    return this.cached && this.cached.server_id === serverId ? this.cached : null;
  }

  override reset(): void {
    this.view = null;
    this.applied = null;
    this.committedPoint = null;
    this.cached = null;
    this.loaded = null;
    this.deleted = [];
    this.source = "none";
    this.savedMs = null;
    this.publish();
  }

  setLiveness(liveness: Liveness, error: UiErrorLike | null = null): void {
    this.liveness = liveness;
    this.error = error;
    this.publish();
  }

  envelope(envelope: StreamEnvelope): void | Promise<void> {
    if (this.stopped(envelope)) return;
    const event = envelope.event;
    if (event.kind !== "items") return;
    if (!followed(envelope.checkpoint, this.session)) return;
    const items = event.items.flatMap((wrapped) =>
      wrapped.stream === "shell" ? [wrapped.item] : [],
    );
    const step = applyShellItems(this.view ?? EMPTY_SHELL, items);
    let view = step.view;
    if (step.deletedThreads.length > 0) {
      this.deleted.push(...step.deletedThreads);
      for (const threadId of step.deletedThreads) this.session.threadDeleted(threadId);
    }
    if (items.some((item) => item.type === "snapshot" || item.type === "synced")) {
      this.source = "live";
    }
    this.liveness = "live";
    this.error = null;
    const checkpoint = envelope.checkpoint;
    if (checkpoint) view = { ...view, position: toPosition(checkpoint.after) };
    this.view = view;
    this.publish();
    if (!checkpoint) return;
    this.applied = checkpoint;
    return this.session.context.committer
      .add(async () => {
        const current = this.view;
        if (!current || current.position === null) return { change: null };
        const ns = await this.session.bind(checkpoint.server_id);
        const deleted = this.deleted.slice();
        return {
          change: { kind: "shell", ns, view: current, deletedThreads: deleted },
          committed: (receipt: CommitReceipt) => {
            if (
              !receipt.committed.some((entry) => entry.ns === ns.id && entry.stream === "shell")
            ) {
              return;
            }
            this.committedPoint = checkpoint;
            this.deleted = this.deleted.filter((id) => !deleted.includes(id));
            this.savedMs = this.session.context.clock.now();
            this.publish();
          },
        };
      })
      .catch((error: unknown) => {
        // Not durable: resume from what is (the router reopens the stream).
        this.applied = this.committedPoint;
        throw error;
      });
  }

  private publish(): void {
    const view = this.view;
    const previous = this.state.peek();
    const projects =
      view && previous.source !== "none" && this.lastView?.projects === view.projects
        ? previous.projects
        : view
          ? [...view.projects.values()].sort(byName)
          : [];
    const threads =
      view && previous.source !== "none" && this.lastView?.threads === view.threads
        ? previous.threads
        : view
          ? [...view.threads.values()].sort((a, b) => b.last_activity_ms - a.last_activity_ms)
          : [];
    this.lastView = view;
    this.state.set({
      source: this.source,
      liveness: this.liveness,
      projects,
      threads,
      savedMs: this.savedMs,
      error: this.error,
    });
  }

  private lastView: ShellView | null = null;
}

/** Where a live event belongs: the thread's conversation binding when it arrived. */
export interface ThreadEventContext {
  readonly bindingId: string | null;
}

type ThreadListener = (event: LiveEvent, context: ThreadEventContext) => void;

/** One thread's stream: its transcript (cached per server), queue and live state. */
export class ThreadSlot extends Slot {
  readonly state: Observable<ThreadWindowState>;
  private thread: ThreadState = null;
  private live: LiveView = emptyLive();
  private applied: StreamCheckpoint | null = null;
  /** The newest checkpoint committed to SQLite (or loaded from it). */
  private committedPoint: StreamCheckpoint | null = null;
  private cached: StreamCheckpoint | null = null;
  private loaded: Promise<void> | null = null;
  private source: DataSource = "none";
  private liveness: Liveness = "idle";
  private error: UiErrorLike | null = null;
  private savedMs: number | null = null;
  private synced = false;
  /** Newest items shown; grows with new items and `loadEarlier`. */
  private shown: number;
  private loadingEarlier = false;
  private readonly listeners = new Set<ThreadListener>();
  private lastItems: readonly TimelineItem[] = [];
  private lastWindow: readonly TimelineItem[] = [];

  constructor(
    session: ServerSession,
    readonly threadId: string,
  ) {
    super(session, `thread/${threadId}`, true);
    this.shown = session.context.limits.pageRows;
    this.state = new Observable<ThreadWindowState>(this.snapshot(), session.context.clock);
  }

  request(): StreamRequest {
    return { stream: "thread", thread_id: this.threadId, after: null };
  }

  onEvent(listener: ThreadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  override prepare(): Promise<void> {
    this.loaded ??= (async () => {
      const ns = this.session.ns;
      if (!ns || this.thread) return;
      const cache = this.session.context.storage.cache;
      // First paint: the newest window only; then the whole cached
      // conversation, which a resumed stream's changes apply to.
      const window = await cache.loadThreadWindow(ns, this.threadId);
      if (!window || this.thread || this.session.ns !== ns) return;
      this.thread = window;
      this.savedMs = window.savedMs;
      this.source = "cache";
      this.publish();
      const full = await cache.loadThread(ns, this.threadId);
      if (!full || this.thread !== window || this.session.ns !== ns) return;
      // Keep the window's objects so rows already on screen stay identical.
      const seen = new Map(window.items.map((item) => [item.id, item]));
      this.thread = { ...full, items: full.items.map((item) => seen.get(item.id) ?? item) };
      this.cached = { server_id: ns.serverId, after: full.position };
      this.committedPoint = this.cached;
      this.publish();
    })().catch((error: unknown) => this.session.context.onError(error));
    return this.loaded;
  }

  override resumeFrom(): StreamCheckpoint | null {
    const serverId = this.session.serverId;
    if (this.applied && this.applied.server_id === serverId) return this.applied;
    if (this.session.expired.has(this.key)) return null;
    return this.cached && this.cached.server_id === serverId ? this.cached : null;
  }

  override reset(): void {
    this.thread = null;
    this.live = emptyLive();
    this.applied = null;
    this.committedPoint = null;
    this.cached = null;
    this.loaded = null;
    this.source = "none";
    this.savedMs = null;
    this.synced = false;
    this.shown = this.session.context.limits.pageRows;
    this.publish();
  }

  override dispose(): void {
    const ns = this.session.ns;
    if (ns) this.session.context.storage.cache.unpin(ns, this.threadId);
    this.listeners.clear();
  }

  /** The thread was deleted (by the shell, or its stream). */
  markDeleted(): void {
    this.thread = { deleted: true };
    this.live = emptyLive();
    this.publish();
  }

  setLiveness(liveness: Liveness, error: UiErrorLike | null = null): void {
    this.liveness = liveness;
    this.error = error;
    this.publish();
  }

  envelope(envelope: StreamEnvelope): void | Promise<void> {
    if (this.stopped(envelope)) {
      if (envelope.event.kind === "ended" && envelope.event.end.reason === "completed") {
        this.markDeleted();
        return this.commitDeleted();
      }
      return;
    }
    const event = envelope.event;
    if (event.kind !== "items") return;
    if (!followed(envelope.checkpoint, this.session)) return;
    const before = this.thread && !("deleted" in this.thread) ? this.thread : null;
    const liveBefore = this.live.live;
    let durable = false;
    for (const wrapped of event.items) {
      if (wrapped.stream !== "thread") continue;
      const item: ThreadItem = wrapped.item;
      switch (item.type) {
        case "live_state":
          this.live = applyLiveState(this.live, item.live);
          continue;
        case "live": {
          this.live = applyLiveEvent(this.live, item.event);
          // The binding as of this item: a snapshot earlier in the same
          // batch counts, though the window hasn't been published yet.
          const current = this.thread && !("deleted" in this.thread) ? this.thread : null;
          const context: ThreadEventContext = { bindingId: current?.thread.binding_id ?? null };
          for (const listener of [...this.listeners]) listener(item.event, context);
          continue;
        }
        case "snapshot":
          this.thread = applyThreadItems(this.thread, [item]);
          this.live = applyLiveState(this.live, item.snapshot.live);
          this.source = "live";
          durable = true;
          continue;
        case "timeline": {
          const current = this.thread && !("deleted" in this.thread) ? this.thread : null;
          const known = current?.items.some((existing) => existing.id === item.item.id) ?? false;
          this.thread = applyThreadItems(this.thread, [item]);
          this.live = observeItem(this.live, item.item, known);
          durable = true;
          continue;
        }
        case "synced":
          this.synced = true;
          this.source = "live";
          this.thread = applyThreadItems(this.thread, [item]);
          continue;
        default:
          this.thread = applyThreadItems(this.thread, [item]);
          durable = true;
      }
    }
    // Receipt of a new live state, before anything renders it (desktop's store
    // does the same): its progress age counts on from now, on the monotonic
    // clock the settling banner reads it with.
    if (this.live.live && this.live.live !== liveBefore) {
      observeProgress(this.live.live, performance.now());
    }
    this.liveness = "live";
    this.error = null;
    const after = this.thread && !("deleted" in this.thread) ? this.thread : null;
    if (after && before && after.items.length > before.items.length) {
      this.shown += after.items.length - before.items.length;
    }
    const binding = after?.thread.binding_id ?? null;
    const ns = this.session.ns;
    if (ns && binding !== null && (before?.thread.binding_id ?? null) === null) {
      // The root draft typed before the agent started follows its first binding.
      void this.session.context.storage.drafts
        .associateBinding(ns, this.threadId, binding)
        .catch((error: unknown) => this.session.context.onError(error));
    }
    const checkpoint = envelope.checkpoint;
    if (checkpoint && after) this.thread = { ...after, position: toPosition(checkpoint.after) };
    this.publish();
    if (!checkpoint) return;
    const moved = this.applied?.after !== checkpoint.after;
    this.applied = checkpoint;
    if (!durable && !moved && this.thread !== null && !("deleted" in this.thread)) return;
    return this.commit(checkpoint.server_id);
  }

  /** Earlier items: cached rows first, then the server's `threads.history`. */
  readonly loadEarlier = async (): Promise<void> => {
    const view = this.thread && !("deleted" in this.thread) ? this.thread : null;
    if (!view || this.loadingEarlier) return;
    if (this.shown < view.items.length) {
      this.shown += this.session.context.limits.pageRows;
      this.publish();
      return;
    }
    if (view.before === null && !view.incomplete) return;
    if (!this.session.online) return;
    this.loadingEarlier = true;
    this.publish();
    try {
      const binding = view.thread.binding_id ?? null;
      const result = await this.session.context.client.call(this.session.machineId, {
        command:
          view.incomplete && binding !== null
            ? {
                command: "threads.binding_history",
                thread_id: this.threadId,
                binding_id: binding,
                before: view.before,
              }
            : { command: "threads.history", thread_id: this.threadId, before: view.before! },
      });
      if (result.command !== "threads.history" && result.command !== "threads.binding_history") {
        return;
      }
      const current = this.thread && !("deleted" in this.thread) ? this.thread : null;
      if (!current || (current.thread.binding_id ?? null) !== binding) return;
      const merged: ThreadView = mergeHistory(current, result.result);
      this.shown += merged.items.length - current.items.length;
      this.thread = merged;
      if (this.applied) void this.commit(this.applied.server_id).catch(() => undefined);
    } catch (error) {
      this.error = toUiError(error);
    } finally {
      this.loadingEarlier = false;
      this.publish();
    }
  };

  private commit(serverId: string): Promise<void> {
    return this.session.context.committer
      .add(async () => {
        const state = this.thread;
        if (state === null || ("deleted" in state ? false : state.position === null)) {
          return { change: null };
        }
        const point = this.applied;
        const ns = await this.session.bind(serverId);
        return {
          change: { kind: "thread", ns, threadId: this.threadId, state },
          committed: (receipt: CommitReceipt) => {
            const key = `thread/${this.threadId}`;
            if (receipt.committed.some((entry) => entry.ns === ns.id && entry.stream === key)) {
              this.committedPoint = point;
              this.savedMs = this.session.context.clock.now();
              this.publish();
            }
          },
        };
      })
      .catch((error: unknown) => {
        // Not durable: resume from what is (the router reopens the stream).
        this.applied = this.committedPoint;
        throw error;
      });
  }

  private commitDeleted(): Promise<void> {
    const serverId = this.session.serverId;
    if (serverId === null) return Promise.resolve();
    return this.session.context.committer.add(async () => ({
      change: {
        kind: "thread",
        ns: await this.session.bind(serverId),
        threadId: this.threadId,
        state: { deleted: true },
      },
    }));
  }

  private publish(): void {
    this.state.set(this.snapshot());
  }

  private snapshot(): ThreadWindowState {
    const state = this.thread;
    const view = state && !("deleted" in state) ? state : null;
    const items = view?.items ?? [];
    let window: readonly TimelineItem[];
    if (items === this.lastItems && this.lastWindow.length === Math.min(this.shown, items.length)) {
      window = this.lastWindow;
    } else {
      window = this.shown >= items.length ? items : items.slice(items.length - this.shown);
      this.lastItems = items;
      this.lastWindow = window;
    }
    return {
      thread: view?.thread ?? null,
      items: window,
      queued: view?.queued ?? null,
      live: this.live.live,
      drafts: this.live.drafts,
      order: this.live.order,
      notices: this.live.notices,
      editorText: this.live.editorText,
      commandsRevision: this.live.commandsRevision,
      hasEarlier:
        view !== null && (window.length < items.length || view.before !== null || view.incomplete),
      loadingEarlier: this.loadingEarlier,
      loadEarlier: this.loadEarlier,
      source: this.source,
      liveness: this.liveness,
      synced: this.synced,
      deleted: state !== null && "deleted" in state,
      savedMs: this.savedMs,
      error: this.error,
    };
  }
}

/** The `server` stream: `ServerInfo`, its last value saved per server. */
export class ServerInfoSlot extends Slot {
  static readonly SNAPSHOT_KEY = "server.info";
  readonly state: Observable<ServerInfoState>;
  private loaded: Promise<void> | null = null;

  constructor(session: ServerSession) {
    super(session, "server", true);
    this.state = new Observable<ServerInfoState>(
      { info: null, savedMs: null, source: "none" },
      session.context.clock,
    );
  }

  request(): StreamRequest {
    return { stream: "server" };
  }

  override prepare(): Promise<void> {
    this.loaded ??= (async () => {
      const ns = this.session.ns;
      if (!ns || this.state.peek().info) return;
      const saved = await this.session.context.storage.snapshots.get<ServerInfo>(
        ns,
        ServerInfoSlot.SNAPSHOT_KEY,
      );
      if (!saved || this.state.peek().info) return;
      this.state.set({ info: saved.value, savedMs: saved.savedMs, source: "cache" });
    })().catch((error: unknown) => this.session.context.onError(error));
    return this.loaded;
  }

  override reset(): void {
    this.loaded = null;
    this.state.set({ info: null, savedMs: null, source: "none" });
  }

  setLiveness(): void {}

  envelope(envelope: StreamEnvelope): void | Promise<void> {
    if (this.stopped(envelope) || envelope.event.kind !== "items") return;
    let info: ServerInfo | null = null;
    for (const wrapped of envelope.event.items) {
      if (wrapped.stream === "server") info = wrapped.item;
    }
    if (!info) return;
    if (this.session.superseded.has(info.server_id)) return;
    if (this.session.serverId !== null && info.server_id !== this.session.serverId) {
      // A new server closes this attempt; the reopened stream reports again.
      this.session.serverChanged(info.server_id);
      return;
    }
    const savedMs = this.session.context.clock.now();
    this.state.set({ info, savedMs, source: "live" });
    const current = this.session.ns;
    if (!current || current.serverId !== info.server_id) return;
    void this.session.context.storage.snapshots
      .put(current, ServerInfoSlot.SNAPSHOT_KEY, info)
      .catch((error: unknown) => this.session.context.onError(error));
  }
}

const EMPTY_GATEWAY: GatewayState = {
  accounts: null,
  login: null,
  live: null,
  policy: null,
  pricing: null,
  fleet: null,
  liveness: "idle",
  error: null,
};

/** The `gateway` stream: account, login, policy and usage status. Never saved. */
export class GatewaySlot extends Slot {
  readonly state: Observable<GatewayState>;

  constructor(session: ServerSession) {
    super(session, "gateway", true);
    this.state = new Observable<GatewayState>(EMPTY_GATEWAY, session.context.clock);
  }

  request(): StreamRequest {
    return { stream: "gateway" };
  }

  override reset(): void {
    this.state.set({ ...EMPTY_GATEWAY, liveness: this.state.peek().liveness });
  }

  setLiveness(liveness: Liveness, error: UiErrorLike | null = null): void {
    this.state.set({ ...this.state.peek(), liveness, error });
  }

  envelope(envelope: StreamEnvelope): void {
    if (this.stopped(envelope) || envelope.event.kind !== "items") return;
    let next: GatewayState = { ...this.state.peek(), liveness: "live", error: null };
    for (const wrapped of envelope.event.items) {
      if (wrapped.stream !== "gateway") continue;
      const item: GatewayItem = wrapped.item;
      switch (item.kind) {
        case "accounts":
          next = { ...next, accounts: item.value };
          break;
        case "login":
          next = { ...next, login: item.value };
          break;
        case "live":
          next = { ...next, live: item.value };
          break;
        case "policy":
          next = { ...next, policy: item.value };
          break;
        case "pricing":
          next = { ...next, pricing: item.value };
          break;
        case "fleet":
          next = { ...next, fleet: item.value };
          break;
      }
    }
    this.state.set(next);
  }
}

/** An escape-hatch stream (terminal, workspace, settings, …): envelopes go straight to its owner. */
export class RawSlot extends Slot {
  constructor(
    session: ServerSession,
    key: string,
    private readonly stream: StreamRequest,
    private readonly from: StreamCheckpoint | null,
    private readonly handler: OpenStreamOptions["onEnvelope"],
    private readonly onLiveness: (liveness: Liveness, error: UiErrorLike | null) => void,
    /** The stream ended or stopped (with why, unless it ended): never reopened here. */
    private readonly done: (error: MeshError | null) => void,
  ) {
    super(session, key, false);
  }

  request(): StreamRequest {
    return this.stream;
  }

  override resumeFrom(): StreamCheckpoint | null {
    return this.from;
  }

  setLiveness(liveness: Liveness, error: UiErrorLike | null = null): void {
    this.onLiveness(liveness, error);
  }

  envelope(envelope: StreamEnvelope): void | Promise<void> {
    const work = this.handler(envelope);
    // The owner sees the end itself; the slot is done.
    if (envelope.event.kind === "ended") this.done(null);
    return work;
  }

  protected override streamStopped(error: MeshError): void {
    this.done(error);
  }
}

/**
 * One paired server as this phone sees it: its namespace in the cache, its
 * connection, and the streams screens share, within its stream cap.
 */
export class ServerSession {
  ns: NamespaceHandle | null = null;
  /** The server state answering now (or last bound); journal positions belong to it. */
  serverId: string | null = null;
  connection: ServerConnection = { state: "offline" };
  /** The features of its last connection in this process, and the server that granted them. */
  private granted: { readonly serverId: string; readonly features: readonly string[] } | null =
    null;
  /** When its inbox was last saved, as the cache said at start (before the inbox loads). */
  cachedAtMs: number | null = null;
  /** Counts the times this machine became connected in this run: a reconnect bumps it. */
  connectionGeneration = 0;
  label: string;
  /** In the background every stream is closed; they resume in the foreground. */
  paused = false;
  /** Streams whose state expired from the idle cache in this process: they start over with a snapshot. */
  readonly expired = new Set<string>();
  /** Servers this machine answered as before the current one: their late envelopes are dropped. */
  readonly superseded = new Set<string>();
  private readonly slots = new Map<string, Slot>();
  private readonly idle = new Map<string, unknown>();
  /** Slots released to zero whose close waits for the microtask (see `release`). */
  private readonly closing = new Set<Slot>();
  private binding: { serverId: string; promise: Promise<NamespaceHandle> } | null = null;
  private acquisitions = 0;
  private retryTimer: unknown = null;
  private rawCount = 0;

  constructor(
    readonly machineId: string,
    label: string,
    readonly context: SessionContext,
  ) {
    this.label = label;
  }

  get online(): boolean {
    return this.connection.state === "connected";
  }

  /**
   * What it granted when last connected, kept while it is away; empty once
   * another server answers for the machine (a stream checkpoint or
   * `server.info` can say so before the machines snapshot does): a
   * replacement's grants are only known when it connects.
   */
  get lastFeatures(): readonly string[] {
    return this.granted?.serverId === this.serverId ? this.granted.features : [];
  }

  /** Adopts the cached namespace (offline start). */
  adopt(ns: NamespaceHandle): void {
    if (this.ns) return;
    this.ns = ns;
    this.serverId = ns.serverId;
  }

  /** The machine's connection changed (machines snapshot). */
  setConnection(connection: ServerConnection, label: string): void {
    const was = this.connection;
    this.connection = connection;
    this.label = label;
    if (connection.state === "connected") {
      this.granted = { serverId: connection.serverId, features: connection.features };
      // A new session id is a new connection even to the same server: the
      // machines feed sends latest state, so a quick reconnect can arrive as
      // connected → connected with no offline snapshot between. It is handled
      // as the reconnect it is, as if that snapshot had been seen.
      const sameConnection =
        was.state === "connected" &&
        was.serverId === connection.serverId &&
        was.sessionId === connection.sessionId;
      if (this.serverId !== null && this.serverId !== connection.serverId) {
        this.serverChanged(connection.serverId);
      }
      if (!sameConnection) {
        this.connectionGeneration++;
        // (Re)connected: confirm the namespace (the label may have changed),
        // then settle what the journal left open before streams resume.
        void this.bind(connection.serverId, true)
          .then(() => this.context.onBound(this))
          .catch((error: unknown) => this.context.onError(error));
      }
    }
    this.fill();
  }

  /** The namespace of `serverId`, binding it (and retiring an older one) when needed. */
  bind(serverId: string, confirm = false): Promise<NamespaceHandle> {
    if (!confirm && this.ns && this.ns.serverId === serverId) return Promise.resolve(this.ns);
    if (this.binding?.serverId === serverId) return this.binding.promise;
    this.serverId = serverId;
    const promise = this.context.storage
      .bindServer({
        appIdentity: this.context.appIdentity,
        instanceId: this.machineId,
        serverId,
        label: this.label,
      })
      .then((ns) => {
        if (this.binding?.promise === promise) this.binding = null;
        this.ns = ns;
        for (const slot of this.slots.values()) {
          if (slot instanceof ThreadSlot && slot.refs > 0) {
            this.context.storage.cache.pin(ns, slot.threadId);
          }
        }
        this.fill();
        return ns;
      });
    this.binding = { serverId, promise };
    promise.catch(() => {
      if (this.binding?.promise === promise) this.binding = null;
    });
    return promise;
  }

  /**
   * The machine answers as another server (reset or reinstalled): what this
   * phone holds of the old one goes. Every shared stream's attempt belongs
   * to the old server, so each is closed (its late envelopes, checkpointed
   * or not, are dropped with the attempt) and reopened without a resume
   * point once the new server's namespace is bound: a snapshot of the new
   * one.
   */
  serverChanged(serverId: string): void {
    if (this.serverId === serverId) return;
    if (this.serverId !== null) this.superseded.add(this.serverId);
    this.superseded.delete(serverId);
    this.serverId = serverId;
    this.expired.clear();
    for (const slot of this.slots.values()) {
      if (!slot.parkable) continue;
      slot.close();
      slot.reset();
    }
    void this.bind(serverId).catch((error: unknown) => this.context.onError(error));
  }

  /**
   * Drops every shared stream's state (Clear cache) and reopens the open
   * ones without a resume point, so they rebuild the cache from a snapshot
   * instead of applying changes to models that are gone.
   */
  resetAll(): void {
    this.expired.clear();
    for (const slot of this.slots.values()) {
      if (!slot.parkable) continue;
      slot.close();
      slot.reset();
    }
    this.fill();
  }

  /** A shared stream if it exists now. */
  existing(key: string): Slot | null {
    return this.slots.get(key) ?? null;
  }

  /** A shared stream, created on first use. */
  slot<T extends Slot>(key: string, create: () => T): T {
    let slot = this.slots.get(key) as T | undefined;
    if (!slot) {
      slot = create();
      this.slots.set(key, slot);
      this.context.onSlotsChanged();
    }
    return slot;
  }

  /** Subscribes to `slot`; returns the release. */
  acquire(slot: Slot): () => void {
    slot.refs++;
    slot.acquired = ++this.acquisitions;
    const timer = this.idle.get(slot.key);
    if (timer !== undefined) {
      this.context.clock.clearTimeout(timer);
      this.idle.delete(slot.key);
    }
    if (slot instanceof ThreadSlot && this.ns)
      this.context.storage.cache.pin(this.ns, slot.threadId);
    void slot.prepare();
    this.fill();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(slot);
    };
  }

  /** Opens an escape-hatch stream (counted in the cap, never parked). */
  async openRaw(
    request: StreamRequest,
    options: OpenStreamOptions,
    onLiveness: (liveness: Liveness, error: UiErrorLike | null) => void = () => undefined,
  ): Promise<{ close(): void }> {
    if (!this.online) {
      throw new ClientError(
        { class: "unavailable", code: "machine.offline", message: `${this.label} is offline.` },
        "",
      );
    }
    if (this.active() >= this.context.limits.streamsPerServer && !this.parkOldest(null)) {
      throw new ClientError(
        {
          class: "unavailable",
          code: "streams.limit",
          message: `${this.label} already has ${this.context.limits.streamsPerServer} open streams.`,
        },
        "",
      );
    }
    const slot: RawSlot = new RawSlot(
      this,
      `raw/${++this.rawCount}`,
      request,
      options.from ?? null,
      options.onEnvelope,
      onLiveness,
      (error) => {
        // Released, so the owner can open it again; it learns why here.
        this.releaseRaw(slot);
        if (error) options.onStopped?.(error);
      },
    );
    this.slots.set(slot.key, slot);
    slot.refs = 1;
    slot.acquired = ++this.acquisitions;
    await slot.open();
    if (slot.status !== "open") {
      this.slots.delete(slot.key);
      // The facade's own error (e.g. `feature.unsupported`), so the owner can fall back.
      throw (
        slot.openError ??
        new ClientError(
          { class: "unavailable", code: "stream.open_failed", message: "The stream did not open." },
          "",
        )
      );
    }
    return { close: () => this.releaseRaw(slot) };
  }

  /** Closes an escape-hatch stream and gives its place in the cap back. */
  private releaseRaw(slot: RawSlot): void {
    if (this.slots.get(slot.key) !== slot) return;
    slot.refs = 0;
    slot.close();
    this.slots.delete(slot.key);
    this.fill();
  }

  /** A thread was deleted: its open view shows it, its memory goes. */
  threadDeleted(threadId: string): void {
    const slot = this.slots.get(`thread/${threadId}`);
    if (slot instanceof ThreadSlot) slot.markDeleted();
  }

  /** Background: close every stream, keep their state. */
  pause(): void {
    this.paused = true;
    for (const slot of this.slots.values()) {
      if (slot.status === "closed" || !slot.parkable) continue;
      slot.close();
      slot.setLiveness("paused");
    }
  }

  resume(): void {
    this.paused = false;
    this.fill();
  }

  /** Closes everything and forgets every stream (server forgotten, app torn down). */
  dispose(): void {
    if (this.retryTimer !== null) this.context.clock.clearTimeout(this.retryTimer);
    for (const timer of this.idle.values()) this.context.clock.clearTimeout(timer);
    this.idle.clear();
    for (const slot of this.slots.values()) {
      slot.close();
      slot.dispose();
    }
    this.slots.clear();
    this.context.onSlotsChanged();
  }

  /** Streams open or opening now. */
  active(): number {
    let count = 0;
    for (const slot of this.slots.values()) if (slot.status !== "closed") count++;
    return count;
  }

  /** Opens wanted streams, newest subscriptions first, within the cap. */
  fill(): void {
    const wanted = [...this.slots.values()]
      .filter((slot) => slot.refs > 0 && slot.status === "closed" && slot.parkable)
      .sort((a, b) => b.acquired - a.acquired);
    if (wanted.length === 0) return;
    if (!this.online || !this.ns || this.paused) {
      for (const slot of wanted)
        slot.setLiveness(this.paused && this.online ? "paused" : "offline");
      return;
    }
    const now = this.context.clock.now();
    for (const slot of wanted) {
      if (slot.failedAt !== null && now - slot.failedAt < this.context.limits.retryMs) continue;
      if (this.active() >= this.context.limits.streamsPerServer && !this.parkOldest(slot)) {
        slot.setLiveness("paused");
        continue;
      }
      void slot.open();
    }
  }

  /** Tries `fill` again after the retry pause (a failed open while connected). */
  retryLater(): void {
    if (this.retryTimer !== null) return;
    this.retryTimer = this.context.clock.setTimeout(() => {
      this.retryTimer = null;
      this.fill();
    }, this.context.limits.retryMs);
  }

  /** Closes the least recently subscribed parkable stream older than `newer`, to make room. */
  private parkOldest(newer: Slot | null): boolean {
    let victim: Slot | null = null;
    for (const slot of this.slots.values()) {
      if (!slot.parkable || slot.status === "closed" || slot === newer) continue;
      if (newer && slot.acquired > newer.acquired) continue;
      if (!victim || slot.acquired < victim.acquired) victim = slot;
    }
    if (!victim) return false;
    victim.close();
    victim.setLiveness("paused");
    return true;
  }

  /**
   * The last subscriber let go. The close waits for a microtask: a screen
   * handing the stream to the next one (focus moving to a sheet or a child
   * thread) releases and acquires in one React commit, and the stream then
   * stays open and live instead of closing and reopening.
   */
  private release(slot: Slot): void {
    slot.refs = Math.max(0, slot.refs - 1);
    if (slot.refs > 0 || this.closing.has(slot)) return;
    this.closing.add(slot);
    queueMicrotask(() => {
      this.closing.delete(slot);
      if (slot.refs > 0 || this.slots.get(slot.key) !== slot) return;
      this.idleSlot(slot);
    });
  }

  /** Closes an unsubscribed stream and keeps its state for the idle period. */
  private idleSlot(slot: Slot): void {
    slot.close();
    slot.setLiveness("idle");
    this.idle.set(
      slot.key,
      this.context.clock.setTimeout(() => {
        this.idle.delete(slot.key);
        if (slot.refs > 0) return;
        this.slots.delete(slot.key);
        this.expired.add(slot.key);
        slot.dispose();
        this.context.onSlotsChanged();
      }, this.context.limits.idleMs),
    );
    this.fill();
  }
}
