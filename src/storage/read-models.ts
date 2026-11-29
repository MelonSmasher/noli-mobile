import type {
  HistoryPage,
  MessageQueue,
  Project,
  ShellItem,
  ThreadItem,
  ThreadSummary,
  TimelineItem,
} from "@melonsmasher/noli-contracts";

import { comparePositions, laterPosition, toPosition, type StreamPosition } from "./position";

/**
 * Whether revision `a` is newer than `b`. Revisions are journal cursors:
 * numbers, or exact decimal strings beyond 2^53, never compared as text.
 */
function newer(a: number | string, b: number | string): boolean {
  return comparePositions(toPosition(a), toPosition(b)) > 0;
}

/*
 * Read models: what the shell and thread streams leave behind, reduced the
 * way Noli Desktop reduces them (staging `app/src/lib/store.svelte.ts`,
 * `#applyThread`, `#upsertItem`, `#earlierItems`, `#bindingSwitched`), minus
 * the ephemeral live state. Values are immutable: a change produces new
 * objects and keeps unchanged rows and items identical, which is what the
 * cache store diffs against to write only what changed.
 *
 * Positions may arrive as numbers (desktop dialect) or decimal strings (the
 * mobile facade's 64-bit dialect); both become `StreamPosition`.
 */

/** A machine's inbox: projects and inbox threads, by id. */
export interface ShellView {
  readonly projects: ReadonlyMap<string, Project>;
  readonly threads: ReadonlyMap<string, ThreadSummary>;
  /** Last applied journal position; `null` before the first positioned item. */
  readonly position: StreamPosition | null;
}

export const EMPTY_SHELL: ShellView = { projects: new Map(), threads: new Map(), position: null };

export interface ShellStep {
  readonly view: ShellView;
  /** Threads the server deleted: their cached conversations go too. */
  readonly deletedThreads: readonly string[];
}

type Positioned = { readonly position: number | string };

function positionOf(item: Positioned): StreamPosition {
  return toPosition(item.position);
}

/** Applies shell items in order. */
export function applyShellItems(view: ShellView, items: readonly ShellItem[]): ShellStep {
  let projects: Map<string, Project> | null = null;
  let threads: Map<string, ThreadSummary> | null = null;
  let position = view.position;
  const deletedThreads: string[] = [];
  const editableProjects = () => (projects ??= new Map(view.projects));
  const editableThreads = () => (threads ??= new Map(view.threads));
  for (const item of items) {
    position = laterPosition(position, positionOf(item));
    switch (item.type) {
      case "snapshot":
        // A snapshot replaces the read model; it is never merged into stale rows.
        projects = new Map(item.projects.map((project) => [project.id, project]));
        threads = new Map(
          item.threads
            .filter((thread) => thread.state !== "archived")
            .map((thread) => [thread.id, thread]),
        );
        position = positionOf(item);
        break;
      case "project":
        editableProjects().set(item.project.id, item.project);
        break;
      case "project_removed":
        editableProjects().delete(item.project_id);
        break;
      case "thread": {
        const current = (threads ?? view.threads).get(item.thread.id);
        if (current && newer(current.revision, item.thread.revision)) break;
        if (item.thread.state === "archived") editableThreads().delete(item.thread.id);
        else editableThreads().set(item.thread.id, item.thread);
        break;
      }
      case "thread_removed":
        editableThreads().delete(item.thread_id);
        break;
      case "thread_deleted":
        editableThreads().delete(item.thread_id);
        deletedThreads.push(item.thread_id);
        break;
      case "clone_finished":
      case "synced":
        break;
    }
  }
  return {
    view: { projects: projects ?? view.projects, threads: threads ?? view.threads, position },
    deletedThreads,
  };
}

/** A thread's row and the transcript of its current conversation. */
export interface ThreadView {
  readonly thread: ThreadSummary;
  /** Oldest first; only on-path items of `thread.binding_id`. */
  readonly items: readonly TimelineItem[];
  /** `threads.history` cursor for the items before `items`; `null` at the start or when unknown. */
  readonly before: string | null;
  /**
   * The conversation switched binding and its earlier history is not merged
   * yet (`threads.binding_history`): `items` may not reach back to the start
   * even though `before` is `null`.
   */
  readonly incomplete: boolean;
  /** The server-owned queue as last reported. Read-only on the phone. */
  readonly queued: MessageQueue | null;
  readonly position: StreamPosition | null;
}

export type ThreadState = ThreadView | { readonly deleted: true } | null;

function shown(item: TimelineItem, thread: ThreadSummary): boolean {
  // A cancelled prompt never reached the agent; the server omits it from snapshots too.
  return (
    item.on_path &&
    item.binding_id === (thread.binding_id ?? null) &&
    !(item.body.kind === "prompt" && item.body.state === "cancelled")
  );
}

/**
 * Inserts or replaces one item (desktop `#upsertItem`): an item that left
 * the active path or belongs to another binding leaves the transcript; a
 * steer or follow-up prompt that just became a history entry moves to the
 * end; any other known item keeps its place.
 */
function upsertItem(items: readonly TimelineItem[], item: TimelineItem, thread: ThreadSummary) {
  const index = items.findIndex((existing) => existing.id === item.id);
  if (!shown(item, thread)) {
    return index < 0 ? items : items.filter((_, position) => position !== index);
  }
  const consumed =
    item.body.kind === "prompt" &&
    item.body.delivery !== "prompt" &&
    item.entry_id != null &&
    (index < 0 || items[index]!.entry_id == null);
  const next = items.slice();
  if (index >= 0 && consumed) next.splice(index, 1);
  else if (index >= 0) next[index] = item;
  if (index < 0 || consumed) next.push(item);
  return next;
}

/** Applies thread items in order. `live` and `live_state` are ephemeral and leave no trace. */
export function applyThreadItems(state: ThreadState, items: readonly ThreadItem[]): ThreadState {
  for (const item of items) {
    if (item.type === "live" || item.type === "live_state") continue;
    if (item.type === "snapshot") {
      const snapshot = item.snapshot;
      const previous = state && !("deleted" in state) ? state : null;
      const fresh: ThreadView = {
        thread: snapshot.thread,
        items: snapshot.items,
        before: snapshot.before ?? null,
        incomplete: false,
        queued: snapshot.queued ?? null,
        position: positionOf(snapshot),
      };
      state = previous ? continueEarlier(previous, fresh) : fresh;
      continue;
    }
    if (state === null || "deleted" in state) {
      // Without a snapshot there is nothing to apply changes to; the stream
      // always starts with one or replays onto a cached view.
      if (item.type === "deleted") state = { deleted: true };
      continue;
    }
    const position = laterPosition(state.position, positionOf(item));
    switch (item.type) {
      case "summary": {
        if (newer(state.thread.revision, item.thread.revision)) {
          state = { ...state, position };
          break;
        }
        const switched = (state.thread.binding_id ?? null) !== (item.thread.binding_id ?? null);
        state = switched
          ? {
              ...state,
              thread: item.thread,
              items: state.items.filter((existing) => shown(existing, item.thread)),
              before: null,
              incomplete: true,
              position,
            }
          : { ...state, thread: item.thread, position };
        break;
      }
      case "queued":
        state = { ...state, queued: item.queue, position };
        break;
      case "timeline":
        state = { ...state, items: upsertItem(state.items, item.item, state.thread), position };
        break;
      case "deleted":
        state = { deleted: true };
        break;
      case "synced":
        state = { ...state, position };
        break;
    }
  }
  return state;
}

/**
 * Keeps the earlier items of `current` when `next`'s window continues them
 * (desktop `#earlierItems`): same binding, and `next` starts at an item
 * `current` holds. Otherwise `next` replaces `current` entirely.
 */
function continueEarlier(current: ThreadView, next: ThreadView): ThreadView {
  const first = next.items[0];
  if (!first || next.before === null) return next;
  if ((current.thread.binding_id ?? null) !== (next.thread.binding_id ?? null)) return next;
  const at = current.items.findIndex((item) => item.id === first.id);
  if (at <= 0) return next;
  return {
    ...next,
    items: [...current.items.slice(0, at), ...next.items],
    before: current.before,
    incomplete: current.incomplete,
  };
}

/**
 * Merges an older page (`threads.history` with `before`) or a branch's
 * history (`threads.binding_history`) in front of the transcript.
 */
export function mergeHistory(view: ThreadView, page: HistoryPage): ThreadView {
  const have = new Set(page.items.map((item) => item.id));
  const older = page.items.filter((item) => shown(item, view.thread));
  return {
    ...view,
    items: [...older, ...view.items.filter((item) => !have.has(item.id))],
    before: page.before ?? null,
    incomplete: false,
  };
}
