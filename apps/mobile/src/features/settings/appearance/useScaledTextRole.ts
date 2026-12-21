import { Platform, useWindowDimensions } from "react-native";

import { resolveComposerTextRole, resolveScaledTextRole } from "../../../lib/appearancePreferences";
import { MOBILE_TYPOGRAPHY, chromeTextFloor } from "../../../lib/typography";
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

/** A text role for chrome (JetBrains Mono), which never renders below 10 however small the text. */
export function useChromeTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const scaled = useScaledTextRole(role);
  const { fontScale } = useWindowDimensions();
  const fontSize = Math.max(chromeTextFloor(fontScale), scaled.fontSize);
  return { fontSize, lineHeight: Math.max(scaled.lineHeight, Math.ceil(fontSize * 1.3)) };
}

export function useComposerTextRole(): ScaledTextRole {
  const body = useScaledTextRole("body");
  const { fontScale } = useWindowDimensions();
  return resolveComposerTextRole(body, fontScale, Platform.OS);
}
