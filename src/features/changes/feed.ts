import type {
  FileDiff,
  StreamItem,
  UiCommandResult,
  WorkspaceGitState,
  WorkspaceState,
} from "@melonsmasher/noli-contracts";

import { errorOf, type ActionState } from "./actions";
import type { AppData } from "../../data";
import {
  diffDigest,
  diffLineCount,
  fileStat,
  latestGit,
  RENDER_CAP,
  utf8Length,
  type ViewedMark,
} from "./model";

/*
 * One thread's workspace on one machine: the `workspace`
 * stream (latest-state `WorkspaceState`, re-sent whole), the last copy kept on
 * the device for offline viewing, lazily fetched per-file diffs, local Git
 * facts, viewed marks and the Git action in progress.
 *
 * The stream is subscribed only while something shows it (the Changes screen,
 * or the open thread for its header badge). Both share one feed and one
 * stream through reference counts; the stream closes a moment after the last
 * viewer leaves, so pushing Changes from the thread does not reopen it.
 */

/** A small value store for `useSyncExternalStore`. */
export class Store<T> {
  #value: T;
  readonly #listeners = new Set<() => void>();

  constructor(value: T) {
    this.#value = value;
  }

  readonly get = (): T => this.#value;

  set(value: T): void {
    if (Object.is(value, this.#value)) return;
    this.#value = value;
    for (const listener of [...this.#listeners]) listener();
  }

  update(change: (value: T) => T): void {
    this.set(change(this.#value));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
}

export type WorkspaceLiveness = "idle" | "connecting" | "live" | "offline" | "ended" | "failed";

export interface WorkspaceView {
  /** Where `workspace` came from: nothing yet, the device's last copy, or the server since opened. */
  readonly source: "none" | "cache" | "live";
  readonly workspace: WorkspaceState | null;
  /** When the cached copy was saved, while `source` is "cache". */
  readonly savedMs: number | null;
  readonly liveness: WorkspaceLiveness;
  readonly error: string | null;
  /** Newest local Git facts: from the stream or an explicit read, whichever was observed last. */
  readonly git: WorkspaceGitState | null;
  readonly viewed: Readonly<Record<string, ViewedMark>>;
}

export type DiffEntry =
  | { readonly state: "loading"; readonly version: string; readonly previous: LoadedDiff | null }
  | { readonly state: "error"; readonly version: string; readonly message: string }
  | ({ readonly state: "loaded"; readonly version: string } & LoadedDiff);

export interface LoadedDiff {
  /** The diff; over the render cap its text is dropped and only `overCap` is kept. */
  readonly diff: FileDiff;
  readonly digest: string;
  readonly overCap: { readonly bytes: number; readonly lines: number } | null;
}

/** The device copy of the workspace, per thread in `data.snapshots` (≤256 KiB; the server's LRU applies). */
interface SavedWorkspace {
  readonly v: 1;
  readonly workspace: WorkspaceState;
}

/** Viewed marks, saved apart from the workspace so either can change alone, an empty set included. */
interface SavedMarks {
  readonly v: 1;
  readonly viewed: Readonly<Record<string, ViewedMark>>;
}

/** UTF-16 units of diff text a feed keeps; the least recently loaded go first past it. */
export const DIFF_BUDGET = 4 * 1024 * 1024;

/** How long a feed with no viewers keeps its stream open. */
export const LINGER_MS = 3_000;
/** Diffs fetched at once; the rest wait in order of request, newest first. */
export const DIFF_CONCURRENCY = 3;
/** The cached copy is written at most this often. */
export const SAVE_DELAY_MS = 1_500;
const RETRY_MS = [1_000, 5_000, 15_000, 30_000] as const;

const INITIAL: WorkspaceView = {
  source: "none",
  workspace: null,
  savedMs: null,
  liveness: "idle",
  error: null,
  git: null,
  viewed: {},
};

/** Who asked for a diff: each jump has its own token; everything else is lazy loading. */
export type DiffOwner = object;
/** Lazy loading: the list showing a file, prefetch, a refresh, a retry. */
export const LAZY: DiffOwner = Object.freeze({ owner: "lazy" });

/** A host timer handle (Hermes and Node differ). */
type Timer = ReturnType<typeof setTimeout>;

const message = (error: unknown): string => errorOf(error).message;

/** What a diff fetched now is valid for: the workspace's content digest (or, from older peers, its read time). */
export function diffVersion(workspace: WorkspaceState | null): string {
  if (!workspace) return "";
  return workspace.content_id ?? `t${workspace.checked_ms}`;
}

export class WorkspaceFeed {
  readonly view = new Store<WorkspaceView>(INITIAL);
  readonly diffs = new Store<ReadonlyMap<string, DiffEntry>>(new Map());
  /** The latest commit, push or review action and where it stands. */
  readonly action = new Store<ActionState | null>(null);
  /** A file the Files sheet asked the list to scroll to. */
  readonly jump = new Store<string | null>(null);

  #refs = 0;
  #linger: Timer | null = null;
  #stream: { close(): void } | null = null;
  #opening = false;
  #online = false;
  #serverId: string | null = null;
  #attempt = 0;
  #retry: Timer | null = null;
  #save: Timer | null = null;
  /** Bumped whenever the stream or server changes: stale callbacks check it. */
  #generation = 0;
  #queue: string[] = [];
  /** Who wants each queued request that hasn't been sent yet. */
  readonly #owners = new Map<string, Set<DiffOwner>>();
  #inflight = 0;
  #gitRead: Promise<void> | null = null;
  /** What changed since the device copy was last written. */
  #workspaceDirty = false;
  #marksDirty = false;

  constructor(
    readonly data: AppData,
    readonly machineId: string,
    readonly threadId: string,
    private readonly options: {
      readonly diffBudget?: number;
      /** Called when the feed went idle and let go of what it held. */
      readonly onIdle?: (feed: WorkspaceFeed) => void;
    } = {},
  ) {}

  get snapshotKey(): string {
    return `changes/${this.threadId}`;
  }

  get marksKey(): string {
    return `changes.viewed/${this.threadId}`;
  }

  /** A viewer appears; the returned function is its leaving. */
  acquire(): () => void {
    this.#refs++;
    this.#idle = false;
    if (this.#linger) {
      clearTimeout(this.#linger);
      this.#linger = null;
    }
    void this.#loadCache();
    this.#ensureStream();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#refs--;
      if (this.#refs > 0) return;
      this.#linger = setTimeout(() => {
        this.#linger = null;
        if (this.#refs !== 0) return;
        this.#closeStream("idle");
        this.#idle = true;
        this.#releaseIfIdle();
      }, LINGER_MS);
    };
  }

  /** Past its linger with no viewers; an action settling then lets the feed go. */
  #idle = false;
  /** An action settling while idle re-runs the cleanup it was pinned against. */
  readonly #actionWatch = this.action.subscribe(() => this.#releaseIfIdle());

  /**
   * Lets go of diffs and leaves the registry, unless a viewer came back or an
   * action is unresolved: a running one, or one whose answer was lost, keeps
   * its command ID (and "Check outcome") until it is reconciled. Re-checked
   * after the flush, which awaits.
   */
  #releaseIfIdle(): void {
    const pinned = (): boolean => {
      const status = this.action.get()?.status;
      return this.#refs !== 0 || !this.#idle || status === "running" || status === "unknown";
    };
    if (pinned()) return;
    void this.flush().then(() => {
      if (pinned()) return;
      this.#idle = false;
      this.diffs.set(new Map());
      this.options.onIdle?.(this);
    });
  }

  /** The machine's connection, as the data layer reports it. Idempotent. */
  connection(online: boolean, serverId: string | null): void {
    const changedServer =
      serverId !== this.#serverId && this.#serverId !== null && serverId !== null;
    if (online === this.#online && serverId === this.#serverId) return;
    this.#online = online;
    if (serverId !== null) this.#serverId = serverId;
    if (changedServer) {
      // Another server answers for the machine (reset or reinstalled): nothing carries over.
      this.#closeStream("idle");
      this.view.set({ ...INITIAL, viewed: {} });
      this.diffs.set(new Map());
    }
    if (!online) {
      this.#closeStream("offline");
      return;
    }
    this.#attempt = 0;
    void this.#loadCache();
    this.#ensureStream();
  }

  #ensureStream(): void {
    if (this.#refs === 0 || !this.#online || this.#stream || this.#opening) return;
    if (this.#retry) return;
    this.#opening = true;
    const generation = ++this.#generation;
    this.view.update((view) => ({ ...view, liveness: "connecting" }));
    this.data.streams
      .open(
        this.machineId,
        { stream: "workspace", thread_id: this.threadId },
        {
          onEnvelope: (envelope) => {
            if (generation !== this.#generation) return;
            const event = envelope.event;
            if (event.kind === "items") {
              let latest: WorkspaceState | null = null;
              for (const item of event.items as StreamItem[])
                if (item.stream === "workspace") latest = item.item;
              if (latest) this.#receive(latest);
            } else if (event.kind === "ended") {
              this.#stream = null;
              const end = event.end;
              this.view.update((view) => ({
                ...view,
                liveness: end.reason === "failed" ? "failed" : "ended",
                error: end.reason === "failed" ? end.error.message : view.error,
              }));
            }
          },
          onStopped: (error) => {
            if (generation !== this.#generation) return;
            this.#stream = null;
            this.view.update((view) => ({
              ...view,
              liveness: this.#online ? "connecting" : "offline",
              error: this.#online ? message(error) : view.error,
            }));
            this.#scheduleRetry();
          },
          onLiveness: (liveness, error) => {
            if (generation !== this.#generation) return;
            if (liveness === "offline")
              this.view.update((view) => ({ ...view, liveness: "offline" }));
            else if (liveness === "failed")
              this.view.update((view) => ({
                ...view,
                liveness: "failed",
                error: error?.message ?? view.error,
              }));
          },
        },
      )
      .then(
        (handle) => {
          this.#opening = false;
          if (generation !== this.#generation || this.#refs === 0 || !this.#online) {
            handle.close();
            return;
          }
          this.#stream = handle;
        },
        (error: unknown) => {
          this.#opening = false;
          if (generation !== this.#generation) return;
          this.view.update((view) => ({
            ...view,
            liveness: this.#online ? "failed" : "offline",
            error: message(error),
          }));
          this.#scheduleRetry();
        },
      );
  }

  #scheduleRetry(): void {
    if (this.#retry || this.#refs === 0 || !this.#online) return;
    const delay = RETRY_MS[Math.min(this.#attempt, RETRY_MS.length - 1)]!;
    this.#attempt++;
    this.#retry = setTimeout(() => {
      this.#retry = null;
      this.#ensureStream();
    }, delay);
  }

  #closeStream(liveness: WorkspaceLiveness): void {
    this.#generation++;
    if (this.#retry) {
      clearTimeout(this.#retry);
      this.#retry = null;
    }
    this.#stream?.close();
    this.#stream = null;
    this.#opening = false;
    this.view.update((view) => (view.liveness === liveness ? view : { ...view, liveness }));
  }

  #receive(workspace: WorkspaceState): void {
    this.#attempt = 0;
    const before = this.view.get();
    const git = latestGit(before.git, workspace.git);
    this.view.set({
      ...before,
      source: "live",
      workspace,
      savedMs: null,
      liveness: "live",
      error: null,
      git,
      viewed: this.#pruneViewed(before.viewed, workspace),
    });
    this.#workspaceDirty = true;
    this.#scheduleSave();
    this.#refreshStaleDiffs(workspace);
    // Older peers omit Git facts from the stream: read them once.
    if (!git) void this.readGit(false);
  }

  /** Drops viewed marks of files that are no longer changed, or whose counts changed. */
  #pruneViewed(
    viewed: Readonly<Record<string, ViewedMark>>,
    workspace: WorkspaceState,
  ): Readonly<Record<string, ViewedMark>> {
    const stats = new Map(workspace.changes.map((file) => [file.path, fileStat(file)]));
    // A mark made before its diff loaded holds only for the contents it was made on.
    const kept = Object.entries(viewed).filter(
      ([path, mark]) =>
        stats.get(path) === mark.stat &&
        (mark.digest !== null || mark.contentId === diffVersion(workspace)),
    );
    if (kept.length === Object.keys(viewed).length) return viewed;
    this.#marksDirty = true;
    return Object.fromEntries(kept);
  }

  async #loadCache(): Promise<void> {
    if (this.view.get().source !== "none") return;
    try {
      const [saved, marks] = await Promise.all([
        this.data.snapshots.get<SavedWorkspace>(this.machineId, this.snapshotKey),
        this.data.snapshots.get<SavedMarks>(this.machineId, this.marksKey),
      ]);
      if (this.view.get().source !== "none") return;
      const workspace = saved?.value?.v === 1 ? saved.value.workspace : null;
      const viewed = marks?.value?.v === 1 && !this.#marksDirty ? marks.value.viewed : null;
      if (!workspace && !viewed) return;
      this.view.update((view) => ({
        ...view,
        ...(workspace
          ? {
              source: "cache" as const,
              workspace,
              savedMs: saved!.savedMs,
              git: latestGit(view.git, workspace.git),
            }
          : {}),
        ...(viewed ? { viewed } : {}),
      }));
    } catch {
      // A cache that cannot be read is no cache: the live state replaces it.
    }
  }

  #scheduleSave(): void {
    if (this.#save) return;
    this.#save = setTimeout(() => {
      this.#save = null;
      void this.flush();
    }, SAVE_DELAY_MS);
  }

  /** Writes the device copy now (tests and idle; the timer does it otherwise). */
  async flush(): Promise<void> {
    clearTimeout(this.#save ?? undefined);
    this.#save = null;
    const view = this.view.get();
    const writes: Promise<void>[] = [];
    // Only what the server sent is saved, never a cached copy written back with a new date.
    if (this.#workspaceDirty && view.source === "live" && view.workspace) {
      this.#workspaceDirty = false;
      const value: SavedWorkspace = { v: 1, workspace: view.workspace };
      writes.push(this.data.snapshots.put(this.machineId, this.snapshotKey, value));
    }
    if (this.#marksDirty) {
      this.#marksDirty = false;
      const value: SavedMarks = { v: 1, viewed: view.viewed };
      writes.push(this.data.snapshots.put(this.machineId, this.marksKey, value));
    }
    // Over the snapshot bound (a huge change list): the screen still works online.
    await Promise.allSettled(writes);
  }

  setViewed(path: string, mark: ViewedMark | null): void {
    this.view.update((view) => {
      const viewed = { ...view.viewed };
      if (mark) viewed[path] = mark;
      else delete viewed[path];
      return { ...view, viewed };
    });
    this.#marksDirty = true;
    this.#scheduleSave();
  }

  /**
   * A loaded diff settles its file's viewed mark: one made before the diff
   * loaded takes its digest (if the file still has the marked counts), and
   * one for different contents is cleared.
   */
  #reconcileMark(path: string, digest: string): void {
    const view = this.view.get();
    const mark = view.viewed[path];
    if (!mark || mark.digest === digest) return;
    const file = view.workspace?.changes.find((candidate) => candidate.path === path);
    if (mark.digest === null && file && fileStat(file) === mark.stat)
      this.setViewed(path, { ...mark, digest });
    else this.setViewed(path, null);
  }

  // ---- diffs ---------------------------------------------------------------

  /**
   * Fetches `path`'s diff unless one for the current contents is loaded or
   * loading. Requests queue newest first, so what the user is looking at
   * now goes ahead of what scrolled past. `owner` says who wants it: a
   * queued request is shared by everyone who asked for it, and
   * `cancelDiffs` only drops it once no owner still wants it.
   */
  requestDiff(path: string, force = false, owner: DiffOwner = LAZY): void {
    const workspace = this.view.get().workspace;
    if (!workspace || !this.#online) return;
    if (!workspace.changes.some((file) => file.path === path)) return;
    const version = diffVersion(workspace);
    const entry = this.diffs.get().get(path);
    const owners = this.#owners.get(path);
    if (!force && entry && entry.version === version && entry.state !== "error") {
      // Already wanted and not sent yet: one more owner of the same request.
      owners?.add(owner);
      return;
    }
    if (this.#queue.includes(path)) {
      this.#queue.splice(this.#queue.indexOf(path), 1);
    }
    this.#queue.unshift(path);
    this.#owners.set(path, new Set([...(owners ?? []), owner]));
    this.#setDiff(path, {
      state: "loading",
      version,
      previous:
        entry?.state === "loaded" ? entry : entry?.state === "loading" ? entry.previous : null,
    });
    this.#pump();
  }

  /**
   * `owner` no longer wants `paths` (a cancelled jump's neighbours). A request
   * that hasn't been sent and that nobody else wants leaves the queue, and
   * its file shows as not loaded (it loads when next scrolled into view).
   * Requests already sent finish.
   */
  cancelDiffs(paths: readonly string[], owner: DiffOwner): void {
    for (const path of paths) {
      const owners = this.#owners.get(path);
      if (!owners?.delete(owner) || owners.size > 0) continue;
      this.#owners.delete(path);
      const at = this.#queue.indexOf(path);
      if (at >= 0) this.#queue.splice(at, 1);
      if (this.diffs.get().get(path)?.state === "loading") this.#setDiff(path, null);
    }
  }

  #setDiff(path: string, entry: DiffEntry | null): void {
    const next = new Map(this.diffs.get());
    // Re-inserted, so iteration order is least recently loaded first.
    next.delete(path);
    if (entry) next.set(path, entry);
    if (entry?.state === "loaded") this.#evict(next, path);
    this.diffs.set(next);
  }

  /** Keeps loaded diff text within the budget, dropping the least recently loaded (never `keep`). */
  #evict(diffs: Map<string, DiffEntry>, keep: string): void {
    const budget = this.options.diffBudget ?? DIFF_BUDGET;
    let total = 0;
    for (const entry of diffs.values())
      if (entry.state === "loaded") total += entry.diff.diff.length;
    for (const [path, entry] of diffs) {
      if (total <= budget) break;
      if (path === keep || entry.state !== "loaded") continue;
      total -= entry.diff.diff.length;
      diffs.delete(path);
    }
  }

  #pump(): void {
    while (this.#inflight < DIFF_CONCURRENCY && this.#queue.length) {
      const path = this.#queue.shift()!;
      // Sent: no longer anyone's to cancel.
      this.#owners.delete(path);
      const entry = this.diffs.get().get(path);
      if (entry?.state !== "loading") continue;
      this.#inflight++;
      const { version } = entry;
      this.data
        .call(this.machineId, {
          command: { command: "workspace.diff", thread_id: this.threadId, path },
        })
        .then((result: UiCommandResult) => {
          if (result.command !== "workspace.diff")
            throw new Error("The server sent another result.");
          const current = this.diffs.get().get(path);
          if (current?.state !== "loading" || current.version !== version) return;
          const text = result.result.diff;
          const bytes = utf8Length(text);
          const lines = diffLineCount(text);
          const overCap =
            bytes > RENDER_CAP.bytes || lines > RENDER_CAP.lines ? { bytes, lines } : null;
          const digest = diffDigest(text);
          this.#setDiff(path, {
            state: "loaded",
            version,
            // Text the phone won't render isn't kept just to report its size.
            diff: overCap ? { ...result.result, diff: "" } : result.result,
            digest,
            overCap,
          });
          this.#reconcileMark(path, digest);
        })
        .catch((error: unknown) => {
          const current = this.diffs.get().get(path);
          if (current?.state !== "loading" || current.version !== version) return;
          this.#setDiff(path, { state: "error", version, message: message(error) });
        })
        .finally(() => {
          this.#inflight--;
          this.#pump();
        });
    }
  }

  /** New contents: loaded diffs of files still changed are fetched again; others are dropped. */
  #refreshStaleDiffs(workspace: WorkspaceState): void {
    const version = diffVersion(workspace);
    const paths = new Set(workspace.changes.map((file) => file.path));
    const stale: string[] = [];
    let next: Map<string, DiffEntry> | null = null;
    for (const [path, entry] of this.diffs.get()) {
      if (!paths.has(path)) {
        next ??= new Map(this.diffs.get());
        next.delete(path);
      } else if (entry.version !== version) stale.push(path);
    }
    if (next) this.diffs.set(next);
    for (const path of stale.reverse()) this.requestDiff(path);
  }

  // ---- local Git -----------------------------------------------------------

  /**
   * Reads local Git (`workspace.git`), or with `reconcile` re-observes it
   * (`workspace.refresh_git`). Never fetches, pulls or writes Git.
   */
  readGit(reconcile: boolean): Promise<void> {
    if (!this.#online) return Promise.resolve();
    if (this.#gitRead && !reconcile) return this.#gitRead;
    const read = this.data
      .call(this.machineId, {
        command: {
          command: reconcile ? "workspace.refresh_git" : "workspace.git",
          thread_id: this.threadId,
        },
      })
      .then((result) => {
        if (result.command === "workspace.git" || result.command === "workspace.refresh_git")
          this.applyGit(result.result);
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.#gitRead === read) this.#gitRead = null;
      });
    this.#gitRead = read;
    return read;
  }

  applyGit(git: WorkspaceGitState): void {
    this.view.update((view) => {
      const latest = latestGit(view.git, git);
      return latest === view.git ? view : { ...view, git: latest };
    });
  }

  get online(): boolean {
    return this.#online;
  }

  dispose(): void {
    this.#actionWatch();
    this.#closeStream("idle");
    clearTimeout(this.#linger ?? undefined);
    clearTimeout(this.#save ?? undefined);
    this.#linger = null;
    this.#save = null;
  }
}

const feeds = new WeakMap<AppData, Map<string, WorkspaceFeed>>();

/** The one feed for a thread's workspace on `data`. */
export function workspaceFeed(
  data: AppData,
  machineId: string,
  threadId: string,
  /** Used only when the feed is created (tests size the diff budget here). */
  create: { readonly diffBudget?: number } = {},
): WorkspaceFeed {
  let map = feeds.get(data);
  if (!map) {
    map = new Map();
    feeds.set(data, map);
  }
  const key = `${machineId}\u0000${threadId}`;
  let feed = map.get(key);
  if (!feed) {
    feed = new WorkspaceFeed(data, machineId, threadId, {
      ...create,
      // An idle feed leaves the registry; the next viewer starts from the device copy.
      onIdle: (idle) => {
        if (map.get(key) === idle) map.delete(key);
      },
    });
    map.set(key, feed);
  }
  return feed;
}
