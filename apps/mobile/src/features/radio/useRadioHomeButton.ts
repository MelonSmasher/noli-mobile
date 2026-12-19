import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useSyncExternalStore } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { getRadio } from "./radio";
import { parseSettings } from "./settings";

const NO_SUBSCRIPTION = () => () => {};

/**
 * Home's Radio button, shown only while the radio is on (Settings › Labs › Radio): whether it is
 * live, for the glyph's tint, and opening the player. Turning the radio on loads its native engine,
 * so a launch with it on loads the engine too; nothing is fetched until Play.
 */
export function useRadioHomeButton(): { readonly live: boolean; readonly open: () => void } | null {
  const navigation = useNavigation();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? (preferences.value.radio ?? null) : null;
  const radio = saved !== null && parseSettings(saved).enabled ? getRadio(saved) : null;
  const live = useSyncExternalStore(
    radio?.subscribe ?? NO_SUBSCRIPTION,
    () => radio?.getSnapshot().status === "live",
  );
  return radio ? { live, open: () => navigation.navigate("RadioPlayer") } : null;
}
