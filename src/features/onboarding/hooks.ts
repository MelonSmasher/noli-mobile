import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import {
  type MachinesSnapshot,
  MeshError,
  type NetworkAvailability,
  type StatusSnapshot,
} from "../../../modules/noli-runtime";
import type { MeshPort } from "./port";
import { describeProblem, type MeshAction, type Problem } from "./problems";
import { type NodeStage, nodeStage } from "./stage";

/** The newest node status, following the status stream while mounted. */
export function useNodeStatus(port: MeshPort): StatusSnapshot | null {
  return useSyncExternalStore(port.subscribeStatus, port.latestStatus);
}

/** The facade's newest machine snapshot, followed while mounted. */
export function useMachineSnapshot(port: MeshPort): MachinesSnapshot | null {
  return useSyncExternalStore(port.subscribeMachines, port.latestMachines);
}

/** One `start` attempt at a time per port, and the reason the last one failed. */
interface StartTracker {
  error: MeshError | null;
  attempt: Promise<void> | null;
  attempted: boolean;
  readonly listeners: Set<() => void>;
}

const trackers = new WeakMap<MeshPort, StartTracker>();

function trackerFor(port: MeshPort): StartTracker {
  let tracker = trackers.get(port);
  if (!tracker) {
    tracker = { error: null, attempt: null, attempted: false, listeners: new Set() };
    trackers.set(port, tracker);
  }
  return tracker;
}

function startNode(port: MeshPort): Promise<void> {
  const tracker = trackerFor(port);
  if (tracker.attempt) return tracker.attempt;
  tracker.attempted = true;
  const attempt = port
    .start()
    .then(
      () => {
        tracker.error = null;
      },
      (error: unknown) => {
        tracker.error =
          error instanceof MeshError ? error : new MeshError("internal", String(error));
      },
    )
    .finally(() => {
      tracker.attempt = null;
      for (const listener of tracker.listeners) listener();
    });
  tracker.attempt = attempt;
  return attempt;
}

/**
 * Opens the node (idempotent: one node per process) and reports why it
 * couldn't, with a retry for the states the user can fix (unlock, discard).
 */
export function useNodeStart(port: MeshPort): {
  readonly error: MeshError | null;
  readonly retry: () => Promise<void>;
} {
  const tracker = trackerFor(port);
  const error = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        tracker.listeners.add(onChange);
        return () => {
          tracker.listeners.delete(onChange);
        };
      },
      [tracker],
    ),
    () => tracker.error,
  );
  useEffect(() => {
    if (!tracker.attempted) void startNode(port);
  }, [port, tracker]);
  return { error, retry: useCallback(() => startNode(port), [port]) };
}

const NETWORK_POLL_MS = 3000;

/**
 * The device network, re-read while the app is in the foreground (and at
 * once on return): the platform reports it to the runtime, which keeps no
 * stream of it.
 */
export function useNetwork(port: MeshPort, active: boolean): NetworkAvailability {
  const [network, setNetwork] = useState<NetworkAvailability>("unknown");
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => {
      port.network().then(
        (value) => live && setNetwork(value),
        () => live && setNetwork("unknown"),
      );
    };
    read();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") read();
    }, NETWORK_POLL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") read();
    });
    return () => {
      live = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [port, active]);
  return network;
}

/** Wall-clock milliseconds, ticking each second while `active` (pairing countdowns). */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // Catch up at once: the clock may have stood still since the last countdown.
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  return now;
}

export interface CommandState {
  /** The action in flight, if any; one at a time. */
  readonly busy: MeshAction | null;
  readonly problem: Problem | null;
  /** Runs `command` unless another is in flight; resolves whether it succeeded. */
  readonly run: (action: MeshAction, command: () => Promise<unknown>) => Promise<boolean>;
  readonly clear: () => void;
}

/** Runs user commands one at a time and keeps the last failure, described. */
export function useCommand(): CommandState {
  const [busy, setBusy] = useState<MeshAction | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async (action: MeshAction, command: () => Promise<unknown>) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(action);
    setProblem(null);
    try {
      await command();
      return true;
    } catch (error) {
      if (mounted.current) setProblem(describeProblem(action, error));
      return false;
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }, []);
  const clear = useCallback(() => setProblem(null), []);
  return { busy, problem, run, clear };
}

/** The node as every onboarding and Machines surface sees it: status, start, network, stage. */
export function useNodeView(port: MeshPort): {
  readonly snapshot: StatusSnapshot | null;
  readonly stage: NodeStage;
  readonly retryStart: () => Promise<void>;
} {
  const snapshot = useNodeStatus(port);
  const start = useNodeStart(port);
  // The network matters until the node is online; then the node reports for itself.
  const network = useNetwork(port, snapshot?.status.state !== "online");
  return {
    snapshot,
    stage: nodeStage({ snapshot, startError: start.error, network }),
    retryStart: start.retry,
  };
}
