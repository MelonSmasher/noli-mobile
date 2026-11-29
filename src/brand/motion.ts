import {
  BRAILLE_DOTS,
  brailleDots,
  EFFORT_RAINBOW_COLORS,
  EFFORT_TWINKLE,
  LOGO_TRAIL,
  SPINNER_FRAME_MS,
  SPINNER_FRAMES,
  TASK_GLYPH_FRAME_MS,
  TASK_GLYPH_FRAMES,
} from "@melonsmasher/noli-presentation/brand";
import { ANIMATION_FPS, CYCLE_MS, MOTION_MS } from "@melonsmasher/noli-presentation/motion";
import { interpolateColor } from "react-native-reanimated";

/**
 * Timing for every brand motif. Geometry, frame tables and the phase-locked
 * clock constants come from @melonsmasher/noli-presentation; the values below
 * that the package does not carry are desktop's app-level CSS values (cited
 * per constant).
 *
 * Functions marked 'worklet' run on the UI thread inside the shared clock's
 * frame callback and animated props; they are plain functions under Jest.
 */

/** OmpProgress: the same ten frames as the spinner, 100 ms each (`OmpProgress.svelte`, 1 s steps(10)). */
export const OMP_PROGRESS_FRAME_MS = 100;
/** The streaming cursor blinks 1 s step-end: visible for the first half (`app.css` cursor-blink). */
export const CURSOR_BLINK_MS = 1000;
export const CURSOR_PATTERN = "⠇";
/** The app runs the logo trail at 800 ms (`app.css` `--noli-logo-speed`); the package default is the component's 1.2 s. */
export const LOGO_WORKING_CYCLE_MS = 800;
/** TaskGlyph blocked: opacity 1 → .35 at 50 %, ease-in-out, 1.6 s (`TaskGlyph.svelte` task-held). */
export const TASK_BLOCKED_PULSE = { durationMs: 1600, low: 0.35 } as const;
/** Active-agents ghost bobs ±2 px, ease-in-out, 4 s (`ThreadStatus.svelte` ghost-bob). */
export const GHOST_BOB = { durationMs: 4000, amplitude: 2 } as const;
/** Glow and sweep keyframe offsets as fractions of `CYCLE_MS`: the peak, and motion end. */
export const GLOW_PEAK = MOTION_MS / 2 / CYCLE_MS;
export const MOTION_END = MOTION_MS / CYCLE_MS;

/** Bitmask over `BRAILLE_DOTS` slots (bit `i` = slot `i`) for a braille pattern. */
export function dotMask(pattern: string): number {
  return brailleDots(pattern).reduce((mask, dot) => mask | (1 << BRAILLE_DOTS.indexOf(dot)), 0);
}

export const SPINNER_MASKS: readonly number[] = SPINNER_FRAMES.map(dotMask);
export const TASK_GLYPH_MASKS: readonly number[] = TASK_GLYPH_FRAMES.map(dotMask);
export const CURSOR_MASK = dotMask(CURSOR_PATTERN);
export const ALL_DOTS_MASK = 0xff;

/** Index of the frame showing at `timeMs` for a discrete step animation. */
export function stepFrame(timeMs: number, frameMs: number, count: number): number {
  "worklet";
  return Math.floor(timeMs / frameMs) % count;
}

/** Fractional position in a cycle with a CSS animation delay (negative: started part-way). */
export function cyclePhase(timeMs: number, durationMs: number, delayMs: number): number {
  "worklet";
  const t = (timeMs - delayMs) / durationMs;
  return t - Math.floor(t);
}

/** CSS `ease-in-out` (cubic-bezier(.42, 0, .58, 1)) at progress `x`. */
export function easeInOut(x: number): number {
  "worklet";
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // x(t) = 3(1-t)²t·.42 + 3(1-t)t²·.58 + t³ is monotonic; bisect for t.
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 24; i++) {
    const u = 1 - t;
    const xt = 3 * u * u * t * 0.42 + 3 * u * t * t * 0.58 + t * t * t;
    if (Math.abs(xt - x) < 1e-6) break;
    if (xt < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return t * t * (3 - 2 * t);
}

/** Logo trail dot opacity: linear 1 → .25 by 35 %, then held (`LOGO_TRAIL`). */
export function trailOpacity(timeMs: number, cycleMs: number, delayCycles: number): number {
  "worklet";
  const p = cyclePhase(timeMs, cycleMs, delayCycles * cycleMs);
  const [start, fade, end] = LOGO_TRAIL.keyframes as readonly {
    offset: number;
    opacity: number;
  }[];
  if (p >= fade!.offset) return end!.opacity;
  return start!.opacity + ((fade!.opacity - start!.opacity) * p) / fade!.offset;
}

/** Sparkle twinkle opacity and scale at `timeMs` (`EFFORT_TWINKLE`, ease-in-out per half). */
export function twinkle(timeMs: number, delayMs: number): [number, number] {
  "worklet";
  const p = cyclePhase(timeMs, EFFORT_TWINKLE.durationMs, delayMs);
  const [low, high] = EFFORT_TWINKLE.keyframes as readonly {
    offset: number;
    opacity: number;
    scale: number;
  }[];
  const k = easeInOut(p < high!.offset ? p / high!.offset : (1 - p) / (1 - high!.offset));
  return [
    low!.opacity + (high!.opacity - low!.opacity) * k,
    low!.scale + (high!.scale - low!.scale) * k,
  ];
}

/** Two-keyframe ease-in-out loop: `a` at 0 % and 100 %, `b` at 50 %. */
export function pingPong(timeMs: number, durationMs: number, a: number, b: number): number {
  "worklet";
  const p = cyclePhase(timeMs, durationMs, 0);
  return a + (b - a) * easeInOut(p < 0.5 ? p * 2 : (1 - p) * 2);
}

/**
 * Max-rank rainbow position: colour `index` blending toward the next by
 * `fraction` (a quarter cycle per colour, linear, back to the first).
 */
export function rainbowPosition(
  timeMs: number,
  durationMs: number,
  delayMs: number,
): [number, number] {
  "worklet";
  const quarters = cyclePhase(timeMs, durationMs, delayMs) * 4;
  const index = Math.floor(quarters);
  return [index % 4, quarters - index];
}

/**
 * The rainbow colour at `timeMs`, as CSS animates `fill` through
 * `EFFORT_RAINBOW_COLORS`: linear in sRGB (gamma 1, as browsers interpolate).
 */
export function rainbowColor(timeMs: number, durationMs: number, delayMs: number): string {
  "worklet";
  const [index, f] = rainbowPosition(timeMs, durationMs, delayMs);
  return interpolateColor(
    f,
    [0, 1],
    [EFFORT_RAINBOW_COLORS[index]!, EFFORT_RAINBOW_COLORS[(index + 1) % 4]!],
    "RGB",
    { gamma: 1 },
  );
}

/**
 * Glow strength (0 = rest, 1 = peak) at a phase-locked clock time: rest at 0,
 * peak at 17.95 % of the 7.8 s cycle, rest again from 35.9 %, ease-in-out.
 */
export function glowStrength(phaseMs: number): number {
  "worklet";
  const p = phaseMs / CYCLE_MS;
  if (p >= MOTION_END) return 0;
  return p < GLOW_PEAK ? easeInOut(p / GLOW_PEAK) : easeInOut((MOTION_END - p) / GLOW_PEAK);
}

/** Timeline sweep position: −1 (one width left) → 1 (one width right) over the first 35.9 %. */
export function sweepPosition(phaseMs: number): number {
  "worklet";
  const p = phaseMs / CYCLE_MS;
  return p >= MOTION_END ? 1 : -1 + 2 * easeInOut(p / MOTION_END);
}

/** Frame period of the phase-locked motifs (24 fps). */
export const LOCKED_FRAME_MS = 1000 / ANIMATION_FPS;

/**
 * Every value the shared clock publishes, derived from its running time.
 * Step values change only on their frame boundaries and `locked` only at
 * 24 fps while moving (it holds `MOTION_MS` for the rest of the cycle), so
 * motifs bound to them re-run only when their frame changes.
 */
export interface ClockFrame {
  readonly spinner: number;
  readonly omp: number;
  readonly task: number;
  readonly cursorVisible: boolean;
  readonly locked: number;
}

export function clockFrame(timeMs: number): ClockFrame {
  "worklet";
  const phase = timeMs % CYCLE_MS;
  return {
    spinner: stepFrame(timeMs, SPINNER_FRAME_MS, SPINNER_MASKS.length),
    omp: stepFrame(timeMs, OMP_PROGRESS_FRAME_MS, SPINNER_MASKS.length),
    task: stepFrame(timeMs, TASK_GLYPH_FRAME_MS, TASK_GLYPH_MASKS.length),
    cursorVisible: timeMs % CURSOR_BLINK_MS < CURSOR_BLINK_MS / 2,
    locked: phase < MOTION_MS ? Math.floor(phase / LOCKED_FRAME_MS) * LOCKED_FRAME_MS : MOTION_MS,
  };
}
