import type { AgentsListResult, SubagentInfo } from "@melonsmasher/noli-contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { useAppData, useServer, useThread, type ThreadWindowState } from "../../data";
import { childAgents, rosterAgents, type AgentScope } from "./model";

/** Desktop's roster poll while the Agents workspace is visible (`subagents.svelte.ts:172-173`). */
export const ROSTER_POLL_MS = 5000;

/** What the phone keeps of a thread's roster for offline reading (`data.snapshots`). */
export interface SavedRoster {
  readonly bindingId: string | null;
  readonly roster: AgentsListResult | null;
  readonly agents: readonly SubagentInfo[];
}

export const rosterKey = (threadId: string) => `agents:${threadId}`;

export interface RosterState {
  readonly window: ThreadWindowState;
  /** Every observed agent, the main session included (for lineage). */
  readonly all: readonly SubagentInfo[];
  /** Children only: sub-agents, advisors and unknown kinds. */
  readonly agents: readonly SubagentInfo[];
  readonly scope: AgentScope;
  /** The roster is the saved copy, from this time; null while it is current. */
  readonly savedMs: number | null;
  /** The last `agents.list` failure, shown beside the roster. */
  readonly error: string | null;
}

/** Whether the app is in the foreground; polls stop while it is not. */
export function useForeground(): boolean {
  const [state, setState] = useState<string | null>(AppState.currentState ?? null);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setState);
    return () => subscription.remove();
  }, []);
  return state === "active";
}

export interface RosterOptions {
  /** The calling screen is on screen: the thread stream is held only then. */
  readonly visible: boolean;
  /** Poll `agents.list` every ROSTER_POLL_MS while visible, live and foregrounded (the roster sheet). */
  readonly poll: boolean;
}

/**
 * A thread's sub-agents: live events first (`Subagents`, `AgentControls`),
 * an `agents.list` read only while the roster is visible, and the saved copy
 * when nothing current is available. Reads never start or resume the root:
 * `agents.list` on a stopped root returns the stored roster.
 */
export function useRoster(
  machineId: string,
  threadId: string,
  { visible, poll }: RosterOptions,
): RosterState {
  const data = useAppData();
  const server = useServer(machineId);
  const window = useThread(machineId, threadId, { enabled: visible });
  const foreground = useForeground();
  const online = server?.online ?? false;
  const binding = window.thread?.binding_id ?? null;
  const current = online && window.source === "live" && window.liveness === "live";
  const rootLive = current && window.live?.process === "live";

  // The offline fallback: the newest roster observed here, or the stored copy until one is.
  const owner = `${machineId}\n${threadId}`;
  const [fallback, setSaved] = useState<{
    owner: string;
    value: SavedRoster;
    savedMs: number;
  } | null>(null);
  const saved = fallback?.owner === owner ? fallback : null;
  useEffect(() => {
    let cancelled = false;
    void data.snapshots.get<SavedRoster>(machineId, rosterKey(threadId)).then((stored) => {
      if (cancelled || !stored) return;
      // A roster observed meanwhile is newer than the stored one.
      setSaved((current) =>
        current?.owner === owner
          ? current
          : { owner, value: stored.value, savedMs: stored.savedMs },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [data, machineId, owner, threadId]);

  const [polled, setPolled] = useState<{
    bindingId: string | null;
    result: AgentsListResult;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const persisted = window.live?.agent_controls?.capabilities["agents.list.persisted"];
  const askPersisted = persisted?.available !== false;
  useEffect(() => {
    if (!poll || !visible || !foreground || !rootLive) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const result = await data.call(machineId, {
          command: {
            command: "agents.list",
            thread_id: threadId,
            ...(askPersisted ? {} : { persisted: false }),
          },
          expected: null,
        });
        if (stopped) return;
        if (result.command === "agents.list")
          setPolled({ bindingId: binding, result: result.result });
        setError(null);
      } catch (failure) {
        if (!stopped) setError(failure instanceof Error ? failure.message : String(failure));
      }
      if (!stopped) timer = setTimeout(() => void run(), ROSTER_POLL_MS);
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [askPersisted, binding, data, foreground, machineId, poll, rootLive, threadId, visible]);

  // The saved copy counts only for the session it was saved under; a poll only for the current one.
  const savedFits = saved !== null && (binding === null || saved.value.bindingId === binding);
  const polledFits = polled !== null && polled.bindingId === binding;
  const base = polledFits ? polled.result.agents : current || !savedFits ? [] : saved.value.agents;
  const controls = current ? (window.live?.agent_controls ?? null) : null;
  const live = current ? window.live?.subagents : undefined;
  const merged = rosterAgents(base, controls, live);
  const key = JSON.stringify(merged);
  // The same array while the roster's content is unchanged, so rows don't re-render per event.
  const [stable, setStable] = useState({ key, all: merged });
  if (stable.key !== key) setStable({ key, all: merged });
  const all = stable.key === key ? stable.all : merged;
  const agents = useMemo(() => childAgents(all), [all]);

  // Keep what was observed live for offline reading, once per change.
  const roster = (polledFits ? polled.result : null) ?? controls ?? null;
  const snapshot = useMemo<SavedRoster | null>(
    () =>
      current && (all.length > 0 || roster) ? { bindingId: binding, roster, agents: all } : null,
    [current, all, roster, binding],
  );
  const savedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const key = `${machineId}\n${threadId}\n${JSON.stringify(snapshot)}`;
    if (savedKey.current === key) return;
    savedKey.current = key;
    void data.snapshots
      .put(machineId, rosterKey(threadId), snapshot)
      .catch(() => false)
      // Kept in memory too, so a disconnect without a remount still has it.
      .finally(() => setSaved({ owner, value: snapshot, savedMs: Date.now() }));
  }, [data, machineId, owner, threadId, snapshot]);

  const scope = useMemo<AgentScope>(
    () => ({
      online,
      rootLive,
      archived: window.thread?.state === "archived",
      superseded: false,
      capabilities:
        (polledFits ? polled.result.capabilities : null) ?? controls?.capabilities ?? null,
    }),
    [online, rootLive, window.thread?.state, polledFits, polled, controls],
  );
  return {
    window,
    all,
    agents,
    scope,
    savedMs: !current && savedFits && base.length ? saved.savedMs : null,
    error,
  };
}
