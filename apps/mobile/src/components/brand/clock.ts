import { makeMutable } from "react-native-reanimated";

import { BrandClockController } from "./clockController";
import { ghostBobFrame, stepBrandClock } from "./motion";

/**
 * The one brand clock (the phone's form of "no per-frame script"): a single Reanimated frame
 * callback advances `time` on the UI thread and publishes each motif's stepped frame. It runs only
 * while the app is in front, motion is allowed and some motif on a focused, visible screen holds it.
 */
export const brandClock = {
  time: makeMutable(0),
  spinner: makeMutable(0),
  runningSpinner: makeMutable(0),
  held: makeMutable(1),
  ghost: makeMutable(ghostBobFrame(0)),
};

/** Advances the brand clock by one frame. */
export function tickBrandClock(dtMs: number) {
  "worklet";
  stepBrandClock(brandClock, dtMs);
}

export const brandClockController = new BrandClockController();
