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

/** Each trail dot's opacity in a spinner frame, by braille dot number (unlisted dots are dark). */
export const SPINNER_DOT_OPACITY: ReadonlyArray<Readonly<Record<number, number>>> =
  SPINNER_FRAMES.map((frame) =>
    Object.fromEntries(frame.map(({ dot, opacity }) => [dot, opacity])),
  );
