import { NavigationContext } from "@react-navigation/native";
import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from "react";

import { useReducedMotionSetting } from "./BrandClockHost";
import { brandClock, brandClockController } from "./clock";

/** Marks a subtree as off screen (a list row scrolled away, a hidden pane); scopes nest. */
export const MotionVisibilityContext = createContext(true);

/** Whether the screen that holds the caller is focused; true outside a navigator. */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!navigation) return () => undefined;
      const offFocus = navigation.addListener("focus", changed);
      const offBlur = navigation.addListener("blur", changed);
      return () => {
        offFocus();
        offBlur();
      };
    },
    [navigation],
  );
  return useSyncExternalStore(subscribe, () => navigation?.isFocused() ?? true);
}

/**
 * For a motif that animates while `active` (a spinner while working). It holds the clock only
 * while it is active, its screen is focused, its subtree is visible and motion is allowed;
 * otherwise it draws its still frame and costs nothing.
 */
export function useMotif(active = true) {
  const focused = useScreenFocused();
  const visible = useContext(MotionVisibilityContext);
  const reducedMotion = useReducedMotionSetting();
  const animate = active && focused && visible && !reducedMotion;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- holds the shared brand clock only while this motif animates on screen
  useEffect(() => (animate ? brandClockController.acquire() : undefined), [animate]);
  return { animate, clock: brandClock };
}
