import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "../../state/preferences";
import { useHomeRadioButton } from "./instance";
import { processRadio } from "./radio";

/** Home's Radio button over the process's radio and the saved setting: see `useHomeRadioButton`. */
export function useRadioHomeButton(): { readonly live: boolean; readonly open: () => void } | null {
  const navigation = useNavigation();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? (preferences.value.radio ?? null) : null;
  return useHomeRadioButton(saved, processRadio, () => navigation.navigate("RadioPlayer"));
}
