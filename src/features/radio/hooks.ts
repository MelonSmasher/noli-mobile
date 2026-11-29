import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";

import { AppState } from "react-native";

import { useReducedMotion } from "../../ui/motion";
import type { RadioController, RadioSnapshot } from "./controller";
import { getRadio } from "./radio";
import { traceCells, traceState, type TraceState } from "./trace";
import { flatTrace, FULL_TRACE, MINI_TRACE, TAP_WINDOW, TRACE_FRAME_MS } from "./waveform";

/** Render tests provide their own controller; the app uses the process's radio. */
export const RadioContext = createContext<RadioController | null>(null);

export function useRadio(): readonly [RadioSnapshot, RadioController] {
  const radio = useContext(RadioContext) ?? getRadio();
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

const FLAT_FRAMES: Readonly<Record<"full" | "mini", TraceFrame>> = {
  full: { layers: [[], [], flatTrace(FULL_TRACE)], state: WAITING },
  mini: { layers: [flatTrace(MINI_TRACE)], state: WAITING },
};

/**
 * The braille oscilloscope for the full player (72 samples, 36 × 2 cells,
 * three layers) or Home's radio button (12 samples, 6 × 1), refreshed every 84 ms from
 * the native tap while the stream is live, the trace is on screen and the app
 * is in the foreground. Off screen, in the background, under reduced motion or while not live it is flat and the tap stops
 * copying.
 */
export function useTrace(kind: "full" | "mini", visible: boolean): TraceFrame {
  const [snapshot, radio] = useRadio();
  const reducedMotion = useReducedMotion();
  const appActive = useAppActive();
  // Backgrounding releases the sampling lease; playback is untouched.
  const active = snapshot.status === "live" && visible && !reducedMotion && appActive;
  // Only set from the timer; null until the first frame of an active trace.
  const [frame, setFrame] = useState<TraceFrame | null>(null);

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

  return (active && frame) || FLAT_FRAMES[kind];
}

const STATUS_LABELS: Readonly<Record<RadioSnapshot["status"], string>> = {
  stopped: "Stopped",
  paused: "Paused",
  connecting: "Connecting…",
  live: "Live",
  error: "Stream unavailable — try again or choose another station",
};

export function statusLabel(status: RadioSnapshot["status"]): string {
  return STATUS_LABELS[status];
}
