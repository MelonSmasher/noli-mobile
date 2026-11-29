import type { NavigationState, PartialState } from "@react-navigation/native";
import { useEffect, useSyncExternalStore } from "react";

import { useServers, useThread } from "../../data";
import { terminalStore, type TerminalStore } from "./store";

/**
 * When a thread's terminals are released (their lifetime): the
 * thread owns them while it is the active thread, the thread of the
 * top-most route that names one. Its own routes (conversation, child
 * threads, terminal, changes, agents, sheets) and screens that name no
 * thread (Settings, Tasks) keep it active. Leaving it (Home, or another
 * thread pushed above it, even with its routes still lower in the stack),
 * the thread being deleted or archived, and the machine being forgotten
 * release them.
 */

type AnyState = NavigationState | PartialState<NavigationState>;

export interface ThreadRef {
  readonly machineId: string;
  readonly threadId: string;
}

function threadOf(params: unknown): ThreadRef | null {
  if (typeof params !== "object" || params === null) return null;
  if (!("machine" in params) || !("thread" in params)) return null;
  const { machine, thread } = params;
  return typeof machine === "string" && typeof thread === "string"
    ? { machineId: machine, threadId: thread }
    : null;
}

/**
 * The active thread: walking down from the focused route (a route's nested
 * navigator sits above the route itself), the first route naming a thread.
 * `null` when no route on screen or below it names one.
 */
export function activeThread(state: AnyState | undefined): ThreadRef | null {
  const routes = state?.routes ?? [];
  const top = Math.min(state?.index ?? routes.length - 1, routes.length - 1);
  for (let i = top; i >= 0; i--) {
    const route = routes[i]!;
    const nested = route.state ? activeThread(route.state) : null;
    if (nested) return nested;
    const own = threadOf(route.params);
    if (own) return own;
  }
  return null;
}

/** `onStateChange` of the app's navigator: once the live terminals' thread isn't active, they're released. */
export function followNavigation(
  state: AnyState | undefined,
  store: TerminalStore = terminalStore,
): void {
  const live = store.live;
  if (!live) return;
  const active = activeThread(state);
  if (active?.machineId !== live.machineId || active.threadId !== live.threadId) {
    store.releaseThread(live.machineId, live.threadId);
  }
}

/** Releases terminals of a machine that is no longer paired (forgotten or reset). */
export function releaseForgotten(
  machineIds: readonly string[],
  store: TerminalStore = terminalStore,
): void {
  const live = store.live;
  if (live && !machineIds.includes(live.machineId)) store.releaseMachine(live.machineId);
}

/** Releases a thread's terminals once it is deleted or archived. */
export function releaseEnded(
  machineId: string,
  threadId: string,
  thread: { readonly deleted: boolean; readonly archived: boolean },
  store: TerminalStore = terminalStore,
): void {
  if (thread.deleted || thread.archived) store.releaseThread(machineId, threadId);
}

function ThreadWatch({
  machineId,
  threadId,
}: {
  readonly machineId: string;
  readonly threadId: string;
}) {
  const window = useThread(machineId, threadId);
  const archived = window.thread?.state === "archived";
  useEffect(() => {
    releaseEnded(machineId, threadId, { deleted: window.deleted, archived });
  }, [machineId, threadId, window.deleted, archived]);
  return null;
}

/** Mounted once inside the data layer: follows the live terminals' thread and machine. */
export function TerminalLifecycle() {
  const live = useSyncExternalStore(terminalStore.subscribe, () => terminalStore.live);
  const servers = useServers();
  useEffect(() => {
    releaseForgotten(servers.map((server) => server.machineId));
  }, [servers]);
  return live ? <ThreadWatch machineId={live.machineId} threadId={live.threadId} /> : null;
}
