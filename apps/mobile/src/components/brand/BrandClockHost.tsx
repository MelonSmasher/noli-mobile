import { useEffect } from "react";
import { useFrameCallback } from "react-native-reanimated";

import {
  isAppActive,
  readReduceMotionEnabled,
  subscribeAppState,
  subscribeReduceMotion,
} from "../../lib/appState";
import { brandClockController, tickBrandClock } from "./clock";

/**
 * Drives the one brand clock. Mounted once; it holds a single frame callback that runs only while
 * the controller lets it, so a screen with nothing animating does no frame work at all.
 */
export function BrandClockHost() {
  const callback = useFrameCallback((info) => {
    "worklet";
    tickBrandClock(info.timeSincePreviousFrame ?? 0);
  }, false);

  // Seeded before the driver attaches, so the clock never starts in the background or for a
  // reduce-motion user (whose setting reads as reduced until the OS answers).
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- follows the app's foreground state and the OS reduced-motion setting into the clock controller
  useEffect(() => {
    const sync = () => {
      brandClockController.setAppActive(isAppActive());
      brandClockController.setReducedMotion(readReduceMotionEnabled());
    };
    sync();
    const offAppState = subscribeAppState(sync);
    const offReduceMotion = subscribeReduceMotion(sync);
    return () => {
      offAppState();
      offReduceMotion();
    };
  }, []);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- hands the native frame callback to the clock controller, which starts and stops it
  useEffect(
    () => brandClockController.attach((running) => callback.setActive(running)),
    [callback],
  );
  return null;
}
