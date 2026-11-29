import { brailleTrace } from "@melonsmasher/noli-presentation/radio";

import type { NativeSamples } from "../../../modules/noli-radio";
import { SAMPLE_JITTER_MS, SAMPLE_TIMEOUT_MS, waveform } from "./waveform";

/**
 * - `waiting`: live, no tapped samples yet (a flat trace).
 * - `fresh`: samples within the 750 ms jitter gate (the trace).
 * - `stale`: older samples (`LATE`).
 * - `unavailable`: the tap failed or delivered nothing for 15 s (`LIVE`).
 */
export type Freshness = "waiting" | "fresh" | "stale" | "unavailable";

export interface TraceState {
  readonly freshness: Freshness;
  /** Why the tap is unavailable, when `freshness` is `unavailable`. */
  readonly reason: string | null;
}

const TIMED_OUT = "Radio visualization samples timed out.";

/**
 * How current the tapped PCM is for a stream live for `liveForMs`. A tap error
 * reported by the engine wins; no samples for 15 s is a failure too, as on desktop.
 */
export function traceState(
  samples: NativeSamples | null,
  tapError: string | null,
  liveForMs: number,
): TraceState {
  if (tapError) return { freshness: "unavailable", reason: tapError };
  if (!samples) {
    return liveForMs > SAMPLE_TIMEOUT_MS
      ? { freshness: "unavailable", reason: TIMED_OUT }
      : { freshness: "waiting", reason: null };
  }
  if (samples.ageMs > SAMPLE_TIMEOUT_MS) return { freshness: "unavailable", reason: TIMED_OUT };
  return { freshness: samples.ageMs > SAMPLE_JITTER_MS ? "stale" : "fresh", reason: null };
}

/**
 * What the player says about its visualizer, or "" while it draws normally.
 * Plain words for listeners: the engine's own reason (`TraceState.reason`)
 * is a developer diagnostic and is not shown.
 */
export function freshnessLabel(state: TraceState): string {
  switch (state.freshness) {
    case "stale":
      return "Visualizer is catching up";
    case "unavailable":
      return "The visualizer can't follow this station";
    case "waiting":
      return "Visualizer starting";
    case "fresh":
      return "";
  }
}

/** Braille cells for `count` trace points from tapped PCM, `rows` cells high. */
export function traceCells(samples: NativeSamples, count: number, rows: number): string[] {
  return brailleTrace(waveform(samples.samples, samples.rate, count), rows);
}
