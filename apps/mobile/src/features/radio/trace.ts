import { msg, type M } from "gt-react-native";
import { BRAILLE_CELL, brailleDots } from "@noli/shared/brand/braille";

import { brailleTrace } from "./core";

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
const FRESHNESS_LABELS = {
  stale: msg("Visualizer is catching up"),
  unavailable: msg("The visualizer can't follow this station"),
  waiting: msg("Visualizer starting"),
} as const;

export function freshnessLabel(m: M, state: TraceState): string {
  return state.freshness === "fresh" ? "" : m(FRESHNESS_LABELS[state.freshness]);
}

/** Braille cells for `count` trace points from tapped PCM, `rows` cells high. */
export function traceCells(samples: NativeSamples, count: number, rows: number): string[] {
  return brailleTrace(waveform(samples.samples, samples.rate, count), rows);
}

/**
 * One SVG path of round dots for a grid of braille cells (`brailleTrace`
 * output: row-major, `columns` cells wide), on the brand's 10 × 18 cell
 * (no braille font).
 */
export function traceDotsPath(cells: readonly string[], columns: number): string {
  let path = "";
  cells.forEach((cell, index) => {
    const x = (index % columns) * BRAILLE_CELL.width;
    const y = Math.floor(index / columns) * BRAILLE_CELL.height;
    for (const { cx, cy, r } of brailleDots(cell)) {
      path += `M${x + cx - r} ${y + cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
  });
  return path;
}
