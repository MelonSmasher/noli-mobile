import { describe, expect, it } from "vite-plus/test";
import { ATTENTION_CYCLE_MS, ATTENTION_MOTION_MS, STREAM_CURSOR } from "@noli/shared/brand/glyphs";
import {
  RUNNING_SPINNER_CYCLE_MS,
  SPINNER_FRAMES,
  SPINNER_FRAME_MS,
} from "@noli/shared/brand/spinner";
import { TASK_GLYPH_FRAMES, TASK_GLYPH_FRAME_MS } from "@noli/shared/brand/taskGlyph";

import { BrandClockController } from "./clockController";
import { cursorVisible, heldOpacity, spinnerFrame, taskFrame, SPINNER_DOT_OPACITY } from "./motion";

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

  it("blinks the stream cursor once a second", () => {
    expect(cursorVisible(0)).toBe(true);
    expect(cursorVisible(STREAM_CURSOR.blinkMs / 2)).toBe(false);
    expect(cursorVisible(STREAM_CURSOR.blinkMs)).toBe(true);
  });
});

describe("the brand clock", () => {
  it("runs only while the app is in front, motion is allowed and a motif holds it", () => {
    const controller = new BrandClockController();
    const runs: boolean[] = [];
    controller.attach((running) => runs.push(running));
    const release = controller.acquire();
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

  it("tells motifs when reduced motion changes, so they draw their still frame", () => {
    const controller = new BrandClockController();
    let changes = 0;
    const unsubscribe = controller.subscribe(() => (changes += 1));
    controller.setReducedMotion(true);
    controller.setReducedMotion(true);
    controller.setReducedMotion(false);
    unsubscribe();
    controller.setReducedMotion(true);
    expect(changes).toBe(2);
  });
});
