/** How long the output takes to return to the selected volume once unducked (desktop: 3 s). */
export const DUCK_RECOVERY_MS = 3000;
/** Fade step, as desktop's `applyVolume`. */
export const FADE_STEP_MS = 25;

/**
 * Output gain (0–1) for a selected volume (0–100). While ducked (dictation records or read aloud
 * reads) it is `min(volume, 50) / 100 × 0.2` (desktop `player.ts:357`); the selected volume itself
 * is never changed.
 */
export function outputGain(volume: number, recording: boolean): number {
  return recording ? (Math.min(volume, 50) / 100) * 0.2 : volume / 100;
}

export interface FadeClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * The radio's output gain. `set` jumps (or, with `fade`, moves linearly over
 * 3 s in 25 ms steps) and hands every value to `apply`; a new `set` cancels a
 * fade in progress and starts from wherever it had reached.
 */
export class GainFader {
  private value: number;
  private timer: unknown = null;

  constructor(
    initial: number,
    private readonly apply: (gain: number) => void,
    private readonly clock: FadeClock,
  ) {
    this.value = initial;
  }

  get gain(): number {
    return this.value;
  }

  set(target: number, fade = false): void {
    this.cancel();
    const from = this.value;
    const started = this.clock.now();
    const step = () => {
      const progress = fade ? Math.min(1, (this.clock.now() - started) / DUCK_RECOVERY_MS) : 1;
      this.value = progress === 1 ? target : from + (target - from) * progress;
      this.apply(this.value);
      this.timer = progress < 1 ? this.clock.setTimeout(step, FADE_STEP_MS) : null;
    };
    step();
  }

  cancel(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}
