import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { cn } from "../../lib/cn";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

/**
 * Noli's checkbox: a square box that shows `[×]` when checked (noli/docs/internals/11_design-language.md),
 * drawn the way the desktop's is, a square-capped cross in the lit colour inside a lit border.
 */
export function CrossCheckbox(props: { readonly checked: boolean; readonly size?: number }) {
  const size = props.size ?? 22;
  const lit = useAppearancePreferences().themeVariables["--color-instrument-lit"];
  return (
    <View
      className={cn(
        "items-center justify-center bg-transparent",
        props.checked ? "border-instrument-lit" : "border-secondary-border",
      )}
      style={{ width: size, height: size, borderRadius: 1, borderWidth: 1.75 }}
    >
      {props.checked ? (
        <Svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none">
          <Path
            d="M5 5L19 19M19 5L5 19"
            stroke={lit}
            strokeWidth={3.5}
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
        </Svg>
      ) : null}
    </View>
  );
}
