import { makeMutable } from "react-native-reanimated";

import { BrandClockController } from "./clockController";
import { cursorVisible, heldOpacity, spinnerFrame, taskFrame } from "./motion";

/**
 * The one brand clock (the phone's form of "no per-frame script"): a single Reanimated frame
 * callback advances `time` on the UI thread and publishes each motif's stepped frame. It runs only
 * while the app is in front, motion is allowed and some motif on a focused, visible screen holds it.
 */
export const brandClock = {
  time: makeMutable(0),
  spinner: makeMutable(0),
  runningSpinner: makeMutable(0),
  task: makeMutable(0),
  held: makeMutable(1),
  cursor: makeMutable(1),
};

/** The longest step one frame may advance the clock, so a stall does not skip motion. */
const MAX_FRAME_STEP_MS = 100;

/** Advances the clock by one frame and assigns only the frames that changed. */
export function tickBrandClock(dtMs: number) {
  "worklet";
  const clock = brandClock;
  const now = clock.time.value + Math.min(Math.max(dtMs, 0), MAX_FRAME_STEP_MS);
  clock.time.value = now;
  const spinner = spinnerFrame(now, false);
  if (clock.spinner.value !== spinner) clock.spinner.value = spinner;
  const running = spinnerFrame(now, true);
  if (clock.runningSpinner.value !== running) clock.runningSpinner.value = running;
  const task = taskFrame(now);
  if (clock.task.value !== task) clock.task.value = task;
  const held = heldOpacity(now);
  if (clock.held.value !== held) clock.held.value = held;
  const cursor = cursorVisible(now) ? 1 : 0;
  if (clock.cursor.value !== cursor) clock.cursor.value = cursor;
}

export const brandClockController = new BrandClockController();
