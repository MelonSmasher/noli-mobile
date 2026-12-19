import { Platform } from "react-native";

export type MobileFontId = "system" | "inter";
export type MobileMonoFontId = "system" | "meslo";

export interface MobileFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly semibold: string;
  readonly bold: string;
}

const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";
// Android drops weights below 700 for system families, so semibold needs Roboto's named medium face.
const SYSTEM_SEMIBOLD_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif-medium";
const SYSTEM_MONO_FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";

// A system family has one name for every weight, so text picks its weight with fontWeight;
// MesloLGS NF does too (app.config.ts maps its weights). Keep bundled names aligned with app.config.ts.
export const MOBILE_FONT_FAMILIES: Readonly<Record<MobileFontId, MobileFontFamilies>> = {
  system: {
    regular: SYSTEM_FAMILY,
    medium: SYSTEM_FAMILY,
    semibold: SYSTEM_SEMIBOLD_FAMILY,
    bold: SYSTEM_FAMILY,
  },
  inter: {
    regular: "Inter-Regular",
    medium: "Inter-Medium",
    semibold: "Inter-SemiBold",
    bold: "Inter-Bold",
  },
};

export const MOBILE_MONO_FONT_FAMILIES: Readonly<Record<MobileMonoFontId, string>> = {
  system: SYSTEM_MONO_FAMILY,
  meslo: "MesloLGS-NF-Regular",
};

/** Prose is in the desktop's sans on both platforms (noli/docs/internals/11_design-language.md). */
export const DEFAULT_MOBILE_FONT_ID: MobileFontId = "inter";
export const DEFAULT_MOBILE_MONO_FONT_ID: MobileMonoFontId = "system";

export function resolveMobileFontId(value: unknown): MobileFontId {
  return value === "system" || value === "inter" ? value : DEFAULT_MOBILE_FONT_ID;
}

export function resolveMobileMonoFontId(value: unknown): MobileMonoFontId {
  return value === "system" || value === "meslo" ? value : DEFAULT_MOBILE_MONO_FONT_ID;
}

export function resolveFontFamilyVariables(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
): Record<string, string> {
  const families = MOBILE_FONT_FAMILIES[fontId];
  return {
    "--font-sans": families.regular,
    "--font-medium": families.medium,
    "--noli-font-semibold": families.semibold,
    "--font-bold": families.bold,
    "--font-mono": MOBILE_MONO_FONT_FAMILIES[monoFontId],
  };
}

/**
 * JetBrains Mono for chrome (labels, buttons, badges, paths, counters, status), whatever the prose
 * font. Each weight is its own family name, as the faces are on iOS. Keep aligned with app.config.ts.
 */
export const CHROME_FONT_FAMILIES = {
  regular: "JetBrainsMono-Regular",
  medium: "JetBrainsMono-Medium",
  bold: "JetBrainsMono-Bold",
} as const;

/**
 * The native bar's title on iOS: the system bar stays, with the chrome font in its title. Mono runs
 * about 15% wider than the sans, so it sets a step smaller than upstream's 18.
 */
export const NATIVE_HEADER_TITLE_STYLE = {
  fontFamily: CHROME_FONT_FAMILIES.bold,
  fontSize: 16,
  fontWeight: "700",
} as const;
