import {
  StackActions,
  type NavigationContainerRefWithCurrent,
  type ParamListBase,
} from "@react-navigation/native";
import { useEffect } from "react";

import type { AppCommand } from "../../modules/noli-composer-keys";
import { homeControls } from "../features/inbox/home-controls";
// Not from ./linking: that imports the route registry, which reaches back here.
import { PRESENTED_ROUTES } from "./presented-routes";

/*
 * What the app's hardware-keyboard shortcuts do. Navigation
 * shortcuts act on the root navigator; "jump to latest" goes to whichever
 * conversation is in front, which listens while focused.
 */

type Listener = () => void;
const jumpListeners = new Set<Listener>();

/** A focused conversation's jump to its latest message, while `enabled`. */
export function useJumpToLatestShortcut(enabled: boolean, jump: () => void): void {
  useEffect(() => {
    if (!enabled) return;
    jumpListeners.add(jump);
    return () => {
      jumpListeners.delete(jump);
    };
  }, [enabled, jump]);
}

export function runAppCommand(
  command: AppCommand,
  ref: NavigationContainerRefWithCurrent<ParamListBase>,
): void {
  if (!ref.isReady()) return;
  // A key cancels a pending ⌘F refocus (a new ⌘F asks again below).
  homeControls.userInteracted();
  switch (command) {
    case "newThread":
      ref.navigate("NewThread");
      return;
    case "settings":
      ref.navigate("Settings");
      return;
    case "back":
      if (ref.canGoBack()) ref.goBack();
      return;
    case "search":
      // Back to the Home under the stack (navigate would push another one);
      // its field takes the cursor once Home is focused again.
      {
        const routes = ref.getRootState()?.routes ?? [];
        const home = routes.findLastIndex((route) => route.name === "Home");
        const closesSheet = routes.slice(home + 1).some((route) => route.name in PRESENTED_ROUTES);
        if (ref.getCurrentRoute()?.name !== "Home") ref.dispatch(StackActions.popTo("Home"));
        homeControls.requestSearchFocus({ closesSheet });
      }
      return;
    case "jumpToLatest":
      for (const listener of [...jumpListeners]) listener();
      return;
  }
}
