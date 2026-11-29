import { useNavigation, type ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Whether the calling route can be seen. A covered route stays mounted under
 * the pushed one (native-stack does not freeze the route directly below the
 * focused one), so routes use this to drop live subscriptions while covered.
 *
 * Driven by native transition events rather than focus: a form sheet over a
 * route blurs it but leaves it on screen, and a back swipe reveals it before
 * focus returns, so it becomes visible as soon as a reveal starts.
 *
 * Adapted from T3 Code `useHomeRouteVisible`
 * (apps/mobile/src/features/home/home-route-visibility.ts), Copyright (c) 2026
 * T3 Tools Inc., MIT License. Generalised from Home to any route.
 */
export function useRouteVisible(): boolean {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  // A cold deep link mounts Home under its Thread without ever showing it.
  const [visible, setVisible] = useState(() => navigation.isFocused());
  useEffect(() => {
    const show = () => setVisible(true);
    const removeStart = navigation.addListener("transitionStart", ({ data }) => {
      if (!data.closing) show();
    });
    const removeEnd = navigation.addListener("transitionEnd", ({ data }) => {
      if (data.closing) setVisible(false);
    });
    // Popping a sheet or a deep-linked route above has no appear event.
    const removeFocus = navigation.addListener("focus", show);
    return () => {
      removeStart();
      removeEnd();
      removeFocus();
    };
  }, [navigation]);
  return visible;
}

/**
 * useSyncExternalStore that unsubscribes while `visible` is false: the last
 * visible value is held and store changes do not re-render. Becoming visible
 * reads the current value in the same render.
 *
 * Adapted from T3 Code `useAtomValueWhileVisible` (same file and licence),
 * generalised from Effect atoms to any external store.
 */
export function useStoreWhileVisible<T>(
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
  visible: boolean,
): T {
  const held = useRef<{ readonly value: T } | null>(null);
  const subscribeWhileVisible = useCallback(
    (onChange: () => void) => (visible ? subscribe(onChange) : () => undefined),
    [subscribe, visible],
  );
  return useSyncExternalStore(subscribeWhileVisible, () => {
    if (visible || held.current === null) held.current = { value: getSnapshot() };
    return held.current.value;
  });
}
