import { Platform, useWindowDimensions } from "react-native";

import { resolveComposerTextRole, resolveScaledTextRole } from "../../../lib/appearancePreferences";
import { CHROME_TEXT_MIN_SIZE, MOBILE_TYPOGRAPHY } from "../../../lib/typography";
import { useAppearancePreferences } from "./AppearancePreferencesProvider";

export interface ScaledTextRole {
  readonly fontSize: number;
  readonly lineHeight: number;
}

/** Avoid CSS-variable subscriptions so palette-only setTheme calls remain native-only. */
export function useScaledTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const { appearance } = useAppearancePreferences();
  return resolveScaledTextRole(role, appearance.baseFontSize);
}

/** A text role for chrome (JetBrains Mono), which never sets below 10 however small the text. */
export function useChromeTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const scaled = useScaledTextRole(role);
  const fontSize = Math.max(CHROME_TEXT_MIN_SIZE, scaled.fontSize);
  return { fontSize, lineHeight: Math.max(scaled.lineHeight, Math.ceil(fontSize * 1.3)) };
}

export function useComposerTextRole(): ScaledTextRole {
  const body = useScaledTextRole("body");
  const { fontScale } = useWindowDimensions();
  return resolveComposerTextRole(body, fontScale, Platform.OS);
}
