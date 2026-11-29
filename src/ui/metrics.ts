import { Platform } from "react-native";

/**
 * Spacing, radii and elevation. Values follow T3 Code's Uniwind setup, where
 * one rem is 14 pt: `min-h-14 px-4 py-3` rows are 49 / 14 / 10.5 pt.
 */
const REM = 14;

export const SPACE = {
  /** 0.25 rem */
  xxs: REM * 0.25,
  /** 0.5 rem */
  xs: REM * 0.5,
  /** 0.75 rem */
  sm: REM * 0.75,
  /** 1 rem: row and screen gutters */
  md: REM,
  /** 1.5 rem: between sections */
  lg: REM * 1.5,
  /** 2 rem: empty-state padding */
  xl: REM * 2,
} as const;

/** Minimum touch target: 44 pt on iOS (HIG), 48 dp on Android (Material). */
export const TOUCH_TARGET = Platform.OS === "android" ? 48 : 44;

export const ROW = {
  minHeight: REM * 3.5,
  paddingHorizontal: REM,
  paddingVertical: REM * 0.75,
  gap: REM * 0.75,
} as const;

export const RADII = {
  groupedSection: Platform.OS === "android" ? 28 : 24,
  card: 20,
  input: 14,
  pill: 999,
  sheet: 28,
  glass: 32,
} as const;

export const CARD_PADDING = REM;

/** Glass floaters are the only shadowed surfaces besides light cards. */
export const GLASS_SHADOW = {
  opacity: { light: 0.08, dark: 0.22 },
  radius: 28,
  offsetY: 14,
  blurIntensity: 28,
} as const;

/** Light cards: the palette's --shadow-sm (0 1px 2px at 8 %). */
export const CARD_SHADOW_LIGHT = { opacity: 0.08, radius: 2, offsetY: 1 } as const;

/** iOS squircle corners; Android ignores the property. */
export const CONTINUOUS_CORNERS = { borderCurve: "continuous" } as const;
