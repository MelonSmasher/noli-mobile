import {
  getActionFromState as getActionFromStateDefault,
  StackActions,
  type NavigationContainerRefWithCurrent,
  type NavigationState,
  type ParamListBase,
  type PartialState,
} from "@react-navigation/native";
import Constants from "expo-constants";

import { getLinkedState } from "./deep-links";
import { PRESENTED_ROUTES } from "./presented-routes";

/** Deep links use the build variant's scheme (noli-dev://, noli-preview://, noli://). */
const LINKING_PREFIXES: string[] = [Constants.expoConfig?.scheme ?? []]
  .flat()
  .map((scheme) => `${scheme}://`);

/**
 * Linking for the static stack. The container takes initialRouteName from
 * here, not from the navigator, so a cold deep link to a thread still has
 * Home beneath it (T3 `App.tsx:42-46`). Links are parsed strictly
 * (deep-links.ts): a refused one opens Not found, never another screen.
 */
export const LINKING = {
  enabled: "auto",
  prefixes: LINKING_PREFIXES,
  config: { initialRouteName: "Home" },
  getStateFromPath: getLinkedState,
} as const;

/**
 * How many presented routes a link to `target` dismisses: every sheet or
 * modal on top of the stack, down to the first pushed route or to a
 * presentation of `target` itself (a Settings link while Settings is open
 * navigates inside it). Home is never dismissed.
 */
export function presentedRoutesAbove(
  routes: readonly { readonly name: string }[],
  target: string,
): number {
  let count = 0;
  for (let index = routes.length - 1; index > 0; index--) {
    const name = routes[index]!.name;
    if (name === target || !(name in PRESENTED_ROUTES)) break;
    count++;
  }
  return count;
}

/**
 * The container's linking options. A link that arrives while the app runs
 * becomes React Navigation's usual NAVIGATE action (pushed screens stay, as
 * in T3), but first the sheets and modals above the stack are dismissed:
 * otherwise iOS would try to present the target over a full-screen modal
 * (Onboarding, AttachmentViewer) and leave that modal on screen.
 *
 * useLinking captures the root state's key before calling this and targets
 * the returned action at it, so the pop and the navigate apply in order to
 * the same root stack.
 */
export function linkingFor(ref: NavigationContainerRefWithCurrent<ParamListBase>) {
  return {
    ...LINKING,
    getActionFromState(
      state: PartialState<NavigationState>,
      options?: Parameters<typeof getActionFromStateDefault>[1],
    ) {
      const target = state.routes[state.index ?? state.routes.length - 1]?.name;
      const root = ref.isReady() ? ref.getRootState() : undefined;
      if (root && target) {
        const count = presentedRoutesAbove(root.routes, target);
        if (count > 0) ref.dispatch({ ...StackActions.pop(count), target: root.key });
      }
      return getActionFromStateDefault(state, options);
    },
  };
}
