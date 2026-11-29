import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { type AppData, AppDataContext, useServers } from "../../data";
import {
  ConnectionLog,
  type LogEntry,
  LOG_SNAPSHOT_KEY,
  reachability,
  type Reachability,
} from "./connection-log";

const LogContext = createContext<ConnectionLog | null>(null);

interface ClearableLog {
  readonly log: ConnectionLog;
  /** Drops the log if a Clear cache was published since it last did. */
  readonly sync: () => void;
}

/**
 * The log over the data layer's per-server snapshots. A Clear cache that
 * committed deletes the saved copies, so the log drops its own: saves are
 * refused from the commit on (`cacheCleared.peek()` changes at once), and
 * the log forgets every entry once the clear is published. Nothing from
 * before the clear is written back.
 */
function clearableLog(data: AppData, now: () => number): ClearableLog {
  let cleared = data.cacheCleared.peek();
  const log = new ConnectionLog(
    {
      load: async (machineId) =>
        (await data.snapshots.get(machineId, LOG_SNAPSHOT_KEY))?.value ?? null,
      save: async (machineId, entries) => {
        if (data.cacheCleared.peek() !== cleared) return;
        await data.snapshots.put(machineId, LOG_SNAPSHOT_KEY, entries);
      },
    },
    now,
  );
  const sync = () => {
    const published = data.cacheCleared.get();
    if (published === cleared) return;
    cleared = published;
    log.clear();
  };
  return { log, sync };
}

/**
 * Keeps the connection log for the app's lifetime: every change of a paired
 * machine's connection the data layer publishes is recorded, whichever
 * screen is open. Saved in the data layer's per-server snapshots, so it is
 * encrypted with the cache and goes when the server is forgotten, the phone
 * is reset or the cache is cleared.
 */
export function ConnectionLogProvider({
  children,
  now = Date.now,
}: {
  readonly children: ReactNode;
  /** Wall time entries are dated with (tests). */
  readonly now?: () => number;
}) {
  const data = useContext(AppDataContext);
  const servers = useServers();
  const [state] = useState(() => (data ? clearableLog(data, now) : null));
  useEffect(() => {
    if (!data || !state) return;
    // A clear published before this subscription counts too.
    state.sync();
    return data.cacheCleared.subscribe(state.sync);
  }, [data, state]);
  useEffect(() => {
    state?.log.observe(servers);
  }, [state, servers]);
  return <LogContext.Provider value={state?.log ?? null}>{children}</LogContext.Provider>;
}

/** The provider's log, if there is one (tests wait on its saves). */
export function useConnectionLog(): ConnectionLog | null {
  return useContext(LogContext);
}

const NO_ENTRIES: readonly LogEntry[] = [];
const NO_REACHABILITY: Reachability = { lastConnectedMs: null, unreachableSinceMs: null };
const noSubscription = () => () => undefined;
const noRevision = () => 0;

export interface MachineLog {
  readonly entries: readonly LogEntry[];
  readonly reachability: Reachability;
}

/** One machine's log, followed while mounted; empty without a provider. */
export function useMachineLog(machineId: string): MachineLog {
  const log = useContext(LogContext);
  useSyncExternalStore(log?.subscribe ?? noSubscription, log?.getRevision ?? noRevision);
  if (!log) return { entries: NO_ENTRIES, reachability: NO_REACHABILITY };
  const entries = log.entries(machineId);
  return { entries, reachability: reachability(entries, log.sessionStartMs) };
}
