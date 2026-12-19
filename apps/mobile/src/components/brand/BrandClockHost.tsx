import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { useFrameCallback } from "react-native-reanimated";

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

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- hands the native frame callback to the clock controller, which starts and stops it
  useEffect(
    () => brandClockController.attach((running) => callback.setActive(running)),
    [callback],
  );

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- follows the app's foreground state and the OS reduced-motion setting into the clock controller
  useEffect(() => {
    const appState = AppState.addEventListener("change", (state) =>
      brandClockController.setAppActive(state !== "background" && state !== "inactive"),
    );
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", (reduced) =>
      brandClockController.setReducedMotion(reduced),
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) =>
      brandClockController.setReducedMotion(reduced),
    );
    return () => {
      appState.remove();
      motion.remove();
    };
  }, []);
  return null;
}

/** Whether brand motion may play: false under the OS reduced-motion setting. */
export function useReducedMotionSetting(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => brandClockController.isReducedMotion);
}

function subscribeReducedMotion(changed: () => void) {
  const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", changed);
  return () => subscription.remove();
}
