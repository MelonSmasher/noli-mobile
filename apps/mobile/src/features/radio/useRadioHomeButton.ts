import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useSyncExternalStore } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { getRadio, peekRadio, subscribeRadioInstance } from "./radio";
import { parseSettings } from "./settings";

const NO_SUBSCRIPTION = () => () => {};

/**
 * Home's Radio button, shown only while the radio is on (Settings › Labs › Radio): whether it is
 * live, for the glyph's tint, and opening the player. Turning the radio on loads its native engine,
 * so a launch with it on loads the engine too, after the first commit; nothing is fetched until
 * Play. Once the radio exists it says whether it is on, so the saved setting is not parsed again.
 */
export function useRadioHomeButton(): { readonly live: boolean; readonly open: () => void } | null {
  const navigation = useNavigation();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const radio = useSyncExternalStore(subscribeRadioInstance, peekRadio);
  const saved = AsyncResult.isSuccess(preferences) ? (preferences.value.radio ?? null) : null;
  const savedOn = radio === null && saved !== null && parseSettings(saved).enabled;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- makes the process's radio after commit rather than while rendering, since making it loads the native engine
  useEffect(() => {
    if (savedOn) getRadio(saved);
  }, [savedOn, saved]);
  const subscribe = radio?.subscribe ?? NO_SUBSCRIPTION;
  const live = useSyncExternalStore(subscribe, () => radio?.getSnapshot().status === "live");
  const on = useSyncExternalStore(subscribe, () => radio?.getSnapshot().settings.enabled ?? false);
  return radio && on ? { live, open: () => navigation.navigate("RadioPlayer") } : null;
}
