import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

/** The hard `4px 4px 0` shadow a floating surface sits on; React Native takes it as a style. */
export function useFloatingShadow() {
  return { boxShadow: useAppearancePreferences().themeVariables["--shadow-floating"] };
}
