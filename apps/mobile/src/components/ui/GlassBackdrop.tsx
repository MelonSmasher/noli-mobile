import { View, type ColorValue } from "react-native";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { themeColorWithAlpha } from "../../lib/mobileTheme";

/** What sits behind a floating surface: opaque, never blurred (Noli's design language). */
export function GlassBackdrop(props: { readonly fallbackColor?: ColorValue }) {
  const { themeVariables } = useAppearancePreferences();
  const color = props.fallbackColor ?? themeVariables["--color-glass-fallback"];
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0 bg-glass-fallback"
      style={{ backgroundColor: typeof color === "string" ? themeColorWithAlpha(color, 1) : color }}
    />
  );
}
