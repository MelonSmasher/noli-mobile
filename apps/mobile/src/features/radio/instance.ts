import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

import { parseSettings } from "./settings";

/** What Home's button and the boundary read of a radio. */
export interface RadioView {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => {
    readonly status: string;
    readonly settings: { readonly enabled: boolean };
  };
}

/** The process's one radio, made on first use: `processRadio` in the app, a fake in tests. */
export interface RadioInstances<Radio extends RadioView> {
  readonly get: (saved: string | null) => Radio;
  readonly peek: () => Radio | null;
  readonly subscribe: (listener: () => void) => () => void;
}

const NO_SUBSCRIPTION = () => () => {};

/**
 * Home's Radio button, shown only while the radio is on (Settings › Labs › Radio), with whether it
 * is live. A launch with the saved setting on makes the radio after the first commit, since making
 * it loads the native engine; nothing is fetched until Play. Once the radio exists it says whether
 * it is on, so the saved setting is not parsed again.
 */
export function useHomeRadioButton<Radio extends RadioView>(
  saved: string | null,
  instances: RadioInstances<Radio>,
  open: () => void,
): { readonly live: boolean; readonly open: () => void } | null {
  const radio = useSyncExternalStore(instances.subscribe, instances.peek);
  const savedOn = radio === null && saved !== null && parseSettings(saved).enabled;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- makes the process's radio after commit rather than while rendering, since making it loads the native engine
  useEffect(() => {
    if (savedOn) instances.get(saved);
  }, [savedOn, saved, instances]);
  const subscribe = radio?.subscribe ?? NO_SUBSCRIPTION;
  const live = useSyncExternalStore(subscribe, () => radio?.getSnapshot().status === "live");
  const on = useSyncExternalStore(subscribe, () => radio?.getSnapshot().settings.enabled ?? false);
  return radio && on ? { live, open } : null;
}

/**
 * The radio a boundary provides, once the saved preferences have loaded (`saved` is undefined
 * until then). It is made in a layout effect, not while rendering, since with Radio on that loads
 * the native engine; the boundary's children follow next render.
 */
export function useBoundaryRadio<Radio extends RadioView>(
  saved: string | null | undefined,
  instances: RadioInstances<Radio>,
): Radio | null {
  const radio = useSyncExternalStore(instances.subscribe, instances.peek);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- makes the process's radio after commit rather than while rendering, since making it can load the native engine
  useLayoutEffect(() => {
    if (radio === null && saved !== undefined) instances.get(saved);
  }, [radio, saved, instances]);
  return radio;
}
