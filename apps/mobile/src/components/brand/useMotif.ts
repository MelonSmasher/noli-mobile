import { NavigationContext } from "@react-navigation/native";
import { useCallback, useContext, useEffect, useSyncExternalStore } from "react";

import { usePaneRole } from "../ui/Pane";
import { useReduceMotionEnabled } from "../../lib/appState";
import { brandClockController } from "./clock";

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
 * Whether a motif that animates while `active` (a spinner while working) should step now: its
 * screen is focused, or it sits in the split view's sidebar, whose route stays unfocused beside
 * the page, and motion is allowed. Only then does it hold the brand clock; otherwise it draws its
 * still frame and costs nothing. Rows scrolled past a list's draw distance are unmounted.
 */
export function useMotif(active = true): boolean {
  const focused = useScreenFocused();
  const inSidebar = usePaneRole() === "sidebar";
  const reducedMotion = useReduceMotionEnabled();
  const animate = active && (focused || inSidebar) && !reducedMotion;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- holds the shared brand clock only while this motif animates on screen
  useEffect(() => (animate ? brandClockController.acquire() : undefined), [animate]);
  return animate;
}
