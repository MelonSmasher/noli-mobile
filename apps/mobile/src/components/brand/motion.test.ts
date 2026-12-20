import { describe, expect, it } from "vite-plus/test";
import { GHOST_BOB_CYCLE_MS, GHOST_BOB_TRAVEL_PERCENT } from "@noli/shared/brand/ghost";
import { ATTENTION_CYCLE_MS, ATTENTION_MOTION_MS, STREAM_CURSOR } from "@noli/shared/brand/glyphs";
import {
  RUNNING_SPINNER_CYCLE_MS,
  SPINNER_FRAMES,
  SPINNER_FRAME_MS,
} from "@noli/shared/brand/spinner";
import { TASK_GLYPH_FRAMES, TASK_GLYPH_FRAME_MS } from "@noli/shared/brand/taskGlyph";

import { BrandClockController } from "./clockController";
import {
  cursorVisible,
  ghostBobOffset,
  heldOpacity,
  spinnerFrame,
  stepBrandClock,
  taskFrame,
  SPINNER_DOT_OPACITY,
} from "./motion";

describe("brand motion frames", () => {
  it("steps the trail spinner every 100ms, and a running thread's once a second per cycle", () => {
    expect(spinnerFrame(0, false)).toBe(0);
    expect(spinnerFrame(SPINNER_FRAME_MS - 1, false)).toBe(0);
    expect(spinnerFrame(SPINNER_FRAME_MS, false)).toBe(1);
    expect(spinnerFrame(SPINNER_FRAME_MS * SPINNER_FRAMES.length, false)).toBe(0);
    const runningFrameMs = RUNNING_SPINNER_CYCLE_MS / SPINNER_FRAMES.length;
    expect(spinnerFrame(runningFrameMs - 1, true)).toBe(0);
    expect(spinnerFrame(runningFrameMs, true)).toBe(1);
    expect(spinnerFrame(RUNNING_SPINNER_CYCLE_MS, true)).toBe(0);
  });

  it("lights each spinner frame's trail and nothing else", () => {
    SPINNER_FRAMES.forEach((frame, index) => {
      expect(SPINNER_DOT_OPACITY[index]).toEqual(
        Object.fromEntries(frame.map(({ dot, opacity }) => [dot, opacity])),
      );
    });
  });

  it("steps the task equalizer every 120ms", () => {
    expect(taskFrame(TASK_GLYPH_FRAME_MS - 1)).toBe(0);
    expect(taskFrame(TASK_GLYPH_FRAME_MS)).toBe(1);
    expect(taskFrame(TASK_GLYPH_FRAME_MS * TASK_GLYPH_FRAMES.length)).toBe(0);
  });

  it("pulses held glyphs four beats in the first 2.8s of every 7.8s, then holds them lit", () => {
    const beat = ATTENTION_MOTION_MS / 4;
    expect([0, beat, beat * 2, beat * 3].map(heldOpacity)).toEqual([1, 0.35, 1, 0.35]);
    expect(heldOpacity(ATTENTION_MOTION_MS)).toBe(1);
    expect(heldOpacity(ATTENTION_CYCLE_MS - 1)).toBe(1);
    expect(heldOpacity(ATTENTION_CYCLE_MS + beat)).toBe(0.35);
  });

  it("bobs the running-subagents ghost down, up and back over one cycle, as web's keyframes do", () => {
    const travel = GHOST_BOB_TRAVEL_PERCENT / 100;
    expect(ghostBobOffset(0)).toBeCloseTo(travel);
    expect(ghostBobOffset(GHOST_BOB_CYCLE_MS / 4)).toBeCloseTo(0);
    expect(ghostBobOffset(GHOST_BOB_CYCLE_MS / 2)).toBeCloseTo(-travel);
    expect(ghostBobOffset(GHOST_BOB_CYCLE_MS)).toBeCloseTo(travel);
  });

  it("blinks the stream cursor once a second", () => {
    expect(cursorVisible(0)).toBe(true);
    expect(cursorVisible(STREAM_CURSOR.blinkMs / 2)).toBe(false);
    expect(cursorVisible(STREAM_CURSOR.blinkMs)).toBe(true);
  });
});

/** A clock frame that counts its writes, so a test sees which frames a step assigns. */
function countedFrame(initial: number) {
  let current = initial;
  return {
    writes: 0,
    get value() {
      return current;
    },
    set value(next: number) {
      this.writes += 1;
      current = next;
    },
  };
}

function countedClock() {
  return {
    time: countedFrame(0),
    spinner: countedFrame(0),
    runningSpinner: countedFrame(0),
    held: countedFrame(1),
  };
}

describe("a brand clock step", () => {
  it("advances at most 100ms a frame and never backwards, so a stall does not skip motion", () => {
    const clock = countedClock();
    stepBrandClock(clock, 16);
    expect(clock.time.value).toBe(16);
    stepBrandClock(clock, 5_000);
    expect(clock.time.value).toBe(116);
    stepBrandClock(clock, -50);
    expect(clock.time.value).toBe(116);
  });

  it("assigns a motif's frame only when it steps", () => {
    const clock = countedClock();
    stepBrandClock(clock, 10);
    stepBrandClock(clock, 10);
    expect([clock.spinner.writes, clock.runningSpinner.writes, clock.held.writes]).toEqual([
      0, 0, 0,
    ]);
    stepBrandClock(clock, SPINNER_FRAME_MS - 20);
    expect(clock.spinner.value).toBe(1);
    expect(clock.spinner.writes).toBe(1);
    expect(clock.held.writes).toBe(0);
  });
});

describe("the brand clock", () => {
  it("runs only while the app is in front, motion is allowed and a motif holds it", () => {
    const controller = new BrandClockController();
    const runs: boolean[] = [];
    controller.attach((running) => runs.push(running));
    const release = controller.acquire();
    // Reduced until the OS setting is known.
    expect(controller.isRunning).toBe(false);
    controller.setReducedMotion(false);
    expect(controller.isRunning).toBe(true);
    controller.setAppActive(false);
    expect(controller.isRunning).toBe(false);
    controller.setAppActive(true);
    controller.setReducedMotion(true);
    expect(controller.isRunning).toBe(false);
    controller.setReducedMotion(false);
    release();
    release();
    expect(controller.consumerCount).toBe(0);
    expect(controller.isRunning).toBe(false);
    expect(runs).toEqual([true, false, true, false, true, false]);
  });
});
