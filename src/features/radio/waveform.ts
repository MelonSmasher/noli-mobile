import { brailleTrace } from "@melonsmasher/noli-presentation/radio";

/** Samples older than this show `LATE` instead of a trace (desktop `stream-samples.ts:3`). */
export const SAMPLE_JITTER_MS = 750;
/** No tapped samples for this long while live: the tap is reported unavailable (desktop: 15 s). */
export const SAMPLE_TIMEOUT_MS = 15_000;
/** Trace refresh interval (desktop `RadioBar.svelte`). */
export const TRACE_FRAME_MS = 84;
/** Samples the native tap hands over per frame: enough to find a rising edge before a 4 ms span. */
export const TAP_WINDOW = 1024;

/** Full player: 72 samples → 36 × 2 cells, current plus two fading layers. */
export const FULL_TRACE = { samples: 72, rows: 2, columns: 36 } as const;
/** Home's radio button: 12 samples → 6 × 1 cells. */
export const MINI_TRACE = { samples: 12, rows: 1, columns: 6 } as const;
/** Opacity of the older, previous and current layers. */
export const TRACE_LAYER_OPACITY = [0.12, 0.28, 1] as const;

/**
 * Reduces PCM in [-1, 1] to `columns` points of a short oscilloscope trace,
 * as desktop's `waveform`: from the first rising zero crossing (so the trace
 * holds still), a 4 ms span averaged per column with fixed gain 2, so silence
 * stays flat.
 */
export function waveform(samples: ArrayLike<number>, rate: number, columns: number): number[] {
  const span = Math.floor(rate * 0.004);
  let start = 0;
  for (let i = 1; i < samples.length - span; i++) {
    if (samples[i - 1]! < 0 && samples[i]! >= 0) {
      start = i;
      break;
    }
  }
  return Array.from({ length: columns }, (_, x) => {
    const from = start + Math.floor((x * span) / columns);
    const to = Math.min(samples.length, start + Math.floor(((x + 1) * span) / columns));
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i]!;
    return Math.max(-1, Math.min(1, (sum / Math.max(1, to - from)) * 2));
  });
}

/** A flat trace: what silence, waiting and a stopped stream draw. */
export function flatTrace(trace: { readonly samples: number; readonly rows: number }): string[] {
  return brailleTrace(Array<number>(trace.samples).fill(0), trace.rows);
}
