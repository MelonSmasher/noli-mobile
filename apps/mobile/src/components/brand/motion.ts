import { GHOST_BOB_CYCLE_MS, GHOST_BOB_TRAVEL_PERCENT } from "@noli/shared/brand/ghost";
import { ATTENTION_CYCLE_MS, ATTENTION_MOTION_MS, STREAM_CURSOR } from "@noli/shared/brand/glyphs";
import {
  RUNNING_SPINNER_CYCLE_MS,
  SPINNER_FRAMES,
  SPINNER_FRAME_MS,
} from "@noli/shared/brand/spinner";
import { TASK_GLYPH_FRAMES, TASK_GLYPH_FRAME_MS } from "@noli/shared/brand/taskGlyph";

/*
 * Every brand motion is a stepped frame of one clock, with the timings Noli's motion test pins
 * (noli/apps/web/src/brand/motion.test.ts). These run on the UI thread, inside the clock's frame
 * callback, so nothing animates per frame in JavaScript.
 */

/** The trail spinner's frame: 100ms a step, or one cycle a second for a running thread. */
export function spinnerFrame(timeMs: number, running: boolean): number {
  "worklet";
  const frameMs = running ? RUNNING_SPINNER_CYCLE_MS / SPINNER_FRAMES.length : SPINNER_FRAME_MS;
  return Math.floor(timeMs / frameMs) % SPINNER_FRAMES.length;
}

/** The in-progress task glyph's equalizer frame, 120ms a step. */
export function taskFrame(timeMs: number): number {
  "worklet";
  return Math.floor(timeMs / TASK_GLYPH_FRAME_MS) % TASK_GLYPH_FRAMES.length;
}

/** A held glyph's opacity: four stepped beats in the first 2.8s of every 7.8s, then lit and still. */
export function heldOpacity(timeMs: number): number {
  "worklet";
  const phase = timeMs % ATTENTION_CYCLE_MS;
  if (phase >= ATTENTION_MOTION_MS) return 1;
  return Math.floor(phase / (ATTENTION_MOTION_MS / 4)) % 2 === 1 ? 0.35 : 1;
}

/** Whether the streaming cursor shows: half of each one-second blink. */
export function cursorVisible(timeMs: number): boolean {
  "worklet";
  return Math.floor(timeMs / (STREAM_CURSOR.blinkMs / 2)) % 2 === 0;
}

/**
 * The running-subagents ghost's offset, as a fraction of its height: down at the cycle's start, up
 * at its middle, eased at both ends. Web eases with CSS ease-in-out; a cosine is the same swing.
 */
export function ghostBobOffset(timeMs: number): number {
  "worklet";
  const phase = (timeMs % GHOST_BOB_CYCLE_MS) / GHOST_BOB_CYCLE_MS;
  return (GHOST_BOB_TRAVEL_PERCENT / 100) * Math.cos(2 * Math.PI * phase);
}

/** The ghost's offset stepped to hundredths of its height: a step under a point, ~11 a second. */
export function ghostBobFrame(timeMs: number): number {
  "worklet";
  return Math.round(ghostBobOffset(timeMs) * 100) / 100;
}

/** The clock's time and the frames it publishes: Reanimated mutables on the phone. */
export interface BrandClockFrames {
  readonly time: { value: number };
  readonly spinner: { value: number };
  readonly runningSpinner: { value: number };
  readonly held: { value: number };
  readonly ghost: { value: number };
}

/** The longest step one frame may advance the clock, so a stall does not skip motion. */
const MAX_FRAME_STEP_MS = 100;

/** Advances the clock by one frame and assigns only the frames that changed. */
export function stepBrandClock(clock: BrandClockFrames, dtMs: number) {
  "worklet";
  const now = clock.time.value + Math.min(Math.max(dtMs, 0), MAX_FRAME_STEP_MS);
  clock.time.value = now;
  const spinner = spinnerFrame(now, false);
  if (clock.spinner.value !== spinner) clock.spinner.value = spinner;
  const running = spinnerFrame(now, true);
  if (clock.runningSpinner.value !== running) clock.runningSpinner.value = running;
  const held = heldOpacity(now);
  if (clock.held.value !== held) clock.held.value = held;
  const ghost = ghostBobFrame(now);
  if (clock.ghost.value !== ghost) clock.ghost.value = ghost;
}

/** Each trail dot's opacity in a spinner frame, by braille dot number (unlisted dots are dark). */
export const SPINNER_DOT_OPACITY: ReadonlyArray<Readonly<Record<number, number>>> =
  SPINNER_FRAMES.map((frame) =>
    Object.fromEntries(frame.map(({ dot, opacity }) => [dot, opacity])),
  );

/**
 * Whether a motif steps: active, on screen (in the selected workspace tab, and in a presented
 * primary column, or else on a focused screen or in a sidebar beside one), with motion allowed.
 */
export function motifAnimates(state: {
  readonly active: boolean;
  readonly tabActive: boolean;
  readonly primaryColumn: { readonly presented: boolean } | null;
  readonly focused: boolean;
  readonly inSidebar: boolean;
  readonly reducedMotion: boolean;
}): boolean {
  const onScreen =
    state.tabActive &&
    (state.primaryColumn ? state.primaryColumn.presented : state.focused || state.inSidebar);
  return state.active && onScreen && !state.reducedMotion;
}
