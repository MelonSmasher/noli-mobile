import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { RadioContext } from "./hooks";
import { getRadio, peekRadio, subscribeRadioInstance } from "./radio";

/**
 * Provides the process's radio to `children` once the saved preferences have loaded. Only Labs
 * and the player mount one, so the radio is never made at launch. It is made in a layout effect,
 * not while rendering, since with Radio on that loads the native engine; children follow next render.
 */
export function RadioBoundary(props: { readonly children: ReactNode }) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? (preferences.value.radio ?? null) : undefined;
  const radio = useSyncExternalStore(subscribeRadioInstance, peekRadio);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- makes the process's radio after commit rather than while rendering, since making it can load the native engine
  useLayoutEffect(() => {
    if (radio === null && saved !== undefined) getRadio(saved);
  }, [radio, saved]);
  if (radio === null) return null;
  return <RadioContext value={radio}>{props.children}</RadioContext>;
}
