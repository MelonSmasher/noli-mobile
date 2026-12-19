import { msg, type M } from "gt-react-native";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import type { RadioController, RadioSnapshot } from "./controller";
import { traceCells, traceState, type TraceState } from "./trace";
import { flatTrace, FULL_TRACE, MINI_TRACE, TAP_WINDOW, TRACE_FRAME_MS } from "./waveform";

/** The process's radio, provided by `RadioBoundary` once the saved settings have loaded. */
export const RadioContext = createContext<RadioController | null>(null);

export function useRadio(): readonly [RadioSnapshot, RadioController] {
  const radio = useContext(RadioContext);
  if (!radio) throw new Error("useRadio needs a RadioBoundary");
  const snapshot = useSyncExternalStore(radio.subscribe, radio.getSnapshot);
  return [snapshot, radio] as const;
}

function subscribeAppState(onChange: () => void): () => void {
  const subscription = AppState.addEventListener("change", onChange);
  return () => subscription.remove();
}

/**
 * Whether the app is in the foreground; a backgrounded or inactive app copies
 * no PCM. A state not yet reported ("unknown" at launch) counts as foreground.
 */
export function useAppActive(): boolean {
  return useSyncExternalStore(
    subscribeAppState,
    () => AppState.currentState !== "background" && AppState.currentState !== "inactive",
  );
}

/** Surfaces showing a trace; the tap copies PCM only while there is at least one. */
const samplingUsers = new WeakMap<RadioController, number>();

function acquireSampling(radio: RadioController): () => void {
  const users = (samplingUsers.get(radio) ?? 0) + 1;
  samplingUsers.set(radio, users);
  if (users === 1) radio.setSampling(true);
  return () => {
    const left = (samplingUsers.get(radio) ?? 1) - 1;
    samplingUsers.set(radio, left);
    if (left === 0) radio.setSampling(false);
  };
}

export interface TraceFrame {
  /** Cell layers, oldest first: three for the full player, one for Home's radio button. */
  readonly layers: readonly (readonly string[])[];
  readonly state: TraceState;
}

const WAITING: TraceState = { freshness: "waiting", reason: null };

// Reduced motion: a still trace that claims nothing is loading.
const STILL_FRAMES: Readonly<Record<"full" | "mini", TraceFrame>> = {
  full: { layers: [[], [], flatTrace(FULL_TRACE)], state: { freshness: "fresh", reason: null } },
  mini: { layers: [flatTrace(MINI_TRACE)], state: { freshness: "fresh", reason: null } },
};

const FLAT_FRAMES: Readonly<Record<"full" | "mini", TraceFrame>> = {
  full: { layers: [[], [], flatTrace(FULL_TRACE)], state: WAITING },
  mini: { layers: [flatTrace(MINI_TRACE)], state: WAITING },
};

/**
 * The braille oscilloscope (full: 36 × 2 cells, three layers; mini: 6 × 1), read every 84 ms from
 * the native tap while live, on screen and in the foreground. Otherwise, or under reduced motion,
 * it is flat and the tap stops copying.
 */
export function useTrace(kind: "full" | "mini", visible: boolean): TraceFrame {
  const [snapshot, radio] = useRadio();
  const reducedMotion = useReducedMotion();
  const appActive = useAppActive();
  // Backgrounding releases the sampling lease; playback is untouched.
  const active = snapshot.status === "live" && visible && !reducedMotion && appActive;
  // Only set from the timer; null until the first frame of an active trace.
  const [frame, setFrame] = useState<TraceFrame | null>(null);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- the 84 ms timer reading the native PCM tap while the trace is on screen
  useEffect(() => {
    if (!active) return;
    const release = acquireSampling(radio);
    const shape = kind === "full" ? FULL_TRACE : MINI_TRACE;
    const liveSince = Date.now();
    const tick = () => {
      const samples = radio.readSamples(TAP_WINDOW);
      const state = traceState(samples, radio.getSnapshot().tapError, Date.now() - liveSince);
      setFrame((current) => {
        const previous = current ?? FLAT_FRAMES[kind];
        // A stale or failed tap keeps the last trace under its LATE / LIVE label.
        if (state.freshness === "stale" || state.freshness === "unavailable") {
          return previous.state.freshness === state.freshness ? previous : { ...previous, state };
        }
        const cells =
          state.freshness === "fresh" && samples
            ? traceCells(samples, shape.samples, shape.rows)
            : flatTrace(shape);
        const layers = kind === "full" ? [...previous.layers.slice(1), cells] : [cells];
        return { layers, state };
      });
    };
    const timer = setInterval(tick, TRACE_FRAME_MS);
    return () => {
      clearInterval(timer);
      release();
      setFrame(null);
    };
  }, [active, kind, radio]);

  return (active && frame) || (reducedMotion ? STILL_FRAMES[kind] : FLAT_FRAMES[kind]);
}

const STATUS_LABELS = {
  stopped: msg("Stopped"),
  paused: msg("Paused"),
  connecting: msg("Connecting…"),
  live: msg("Live"),
  error: msg("Stream unavailable. Try again or choose another station."),
} as const;

export function statusLabel(m: M, status: RadioSnapshot["status"]): string {
  return m(STATUS_LABELS[status]);
}
