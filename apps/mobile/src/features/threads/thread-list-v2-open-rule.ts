import { I18nManager, type ViewStyle } from "react-native";

import type { MobileThemeVariables } from "../../lib/mobileTheme";

/** The open thread carries a lit rule on its leading edge (Noli's design language). */
export function openRowRule(theme: MobileThemeVariables): ViewStyle {
  return {
    boxShadow: [
      {
        // The leading edge: left, or right in RTL.
        offsetX: I18nManager.isRTL ? -2 : 2,
        offsetY: 0,
        blurRadius: 0,
        color: theme["--color-instrument-lit"],
        inset: true,
      },
    ],
  };
}
