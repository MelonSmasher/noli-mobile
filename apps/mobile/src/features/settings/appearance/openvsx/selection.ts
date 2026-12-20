import {
  DEFAULT_MOBILE_THEME_ID,
  isAvailableMobileThemeId,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeMode,
} from "../../../../lib/mobileTheme";
import {
  capacityProblem,
  MAX_THEMES_BYTES,
  readInstalledThemes,
  serializeInstalledThemes,
  withoutTheme,
  withTheme,
  type CapacityProblem,
  type InstalledTheme,
} from "./store";

/** The mobile preferences that name themes (persistence/mobile-preferences.ts). */
interface ThemePreferences {
  readonly themes?: string;
  readonly themeId?: MobileThemeId;
  readonly lightThemeId?: MobileThemeId;
  readonly darkThemeId?: MobileThemeId;
}

const SLOTS: ReadonlyArray<
  readonly ["themeId" | "lightThemeId" | "darkThemeId", MobileThemeAppearance | undefined]
> = [
  ["themeId", undefined],
  ["lightThemeId", "light"],
  ["darkThemeId", "dark"],
];

/**
 * The theme fields of saved preferences worth keeping: `themes` as written (a longer value than
 * installing allows is dropped), and each theme id only while it names a built-in, or an installed
 * variant in a slot of its appearance.
 */
export function sanitizeThemePreferences(parsed: {
  readonly [K in keyof ThemePreferences]?: unknown;
}): ThemePreferences {
  const themes =
    typeof parsed.themes === "string" &&
    new TextEncoder().encode(parsed.themes).byteLength <= MAX_THEMES_BYTES
      ? parsed.themes
      : undefined;
  const installed = readInstalledThemes(themes);
  const kept: { -readonly [K in keyof ThemePreferences]: ThemePreferences[K] } = {};
  if (themes !== undefined) kept.themes = themes;
  for (const [key, appearance] of SLOTS) {
    const value: unknown = parsed[key];
    if (isAvailableMobileThemeId(value, installed, appearance)) kept[key] = value;
  }
  return kept;
}

const APPEARANCE_SLOT = { light: "lightThemeId", dark: "darkThemeId" } as const;
const OTHER_APPEARANCE = { light: "dark", dark: "light" } as const;

/**
 * `themes` saved, with every theme id that no longer names one of them back on the default. A
 * variant an update turned to the other appearance moves to that appearance's slot, unless the
 * user's choice there still stands (an absent slot follows `themeId`, as the theme resolves).
 */
function savedWith(current: ThemePreferences, themes: readonly InstalledTheme[]): ThemePreferences {
  const text = themes.length === 0 ? undefined : serializeInstalledThemes(themes);
  const installed = readInstalledThemes(text);
  const patch: { -readonly [K in keyof ThemePreferences]: ThemePreferences[K] } = { themes: text };
  const valid = (value: MobileThemeId | undefined, appearance?: MobileThemeAppearance) =>
    value !== undefined && isAvailableMobileThemeId(value, installed, appearance);
  const before = readInstalledThemes(current.themes);
  const wasOf = (value: MobileThemeId | undefined, appearance: MobileThemeAppearance) =>
    value !== undefined && isAvailableMobileThemeId(value, before, appearance);
  // What each appearance shows: its own slot, or `themeId` when it has none.
  const shown = (appearance: MobileThemeAppearance) =>
    current[APPEARANCE_SLOT[appearance]] ?? current.themeId;
  // `themeId` falls back when its theme is gone.
  if (current.themeId !== undefined && !valid(current.themeId))
    patch.themeId = DEFAULT_MOBILE_THEME_ID;
  // First every appearance whose shown theme is gone, or no longer of it, falls back.
  const fallen = new Set<MobileThemeAppearance>();
  for (const appearance of ["light", "dark"] as const) {
    const value = shown(appearance);
    if (value === undefined || valid(value, appearance)) continue;
    patch[APPEARANCE_SLOT[appearance]] = DEFAULT_MOBILE_THEME_ID;
    fallen.add(appearance);
  }
  // A choice still standing: the theme an appearance shows, past the default.
  const stands = (appearance: MobileThemeAppearance) => {
    const value = shown(appearance);
    return !fallen.has(appearance) && value !== DEFAULT_MOBILE_THEME_ID && valid(value, appearance);
  };
  // Then each fallen variant the update turned (it was of this appearance, and is now of the
  // other) moves there, where no choice stands.
  for (const appearance of fallen) {
    const value = shown(appearance);
    const turned = OTHER_APPEARANCE[appearance];
    if (wasOf(value, appearance) && valid(value, turned) && !stands(turned))
      patch[APPEARANCE_SLOT[turned]] = value;
  }
  return patch;
}

/** Why `theme` cannot be installed beside the themes in `current`; null when it fits. */
export function installProblem(
  current: ThemePreferences,
  theme: InstalledTheme,
): CapacityProblem | null {
  return capacityProblem(withTheme(readInstalledThemes(current.themes).themes, theme));
}

/**
 * The patch that installs `theme`, or updates the installed one with its id. An update keeps the
 * variants in use whose labels it still has. Nothing changes when it would not fit.
 */
export function installThemePatch(
  current: ThemePreferences,
  theme: InstalledTheme,
): ThemePreferences {
  const themes = withTheme(readInstalledThemes(current.themes).themes, theme);
  return capacityProblem(themes) ? {} : savedWith(current, themes);
}

/** The patch that removes the installed theme `id`; its variants in use fall back to the default. */
export function removeThemePatch(current: ThemePreferences, id: string): ThemePreferences {
  return savedWith(current, withoutTheme(readInstalledThemes(current.themes).themes, id));
}

/**
 * The mode to switch to when a variant is picked, or null to keep the current one. A variant
 * fills its own appearance's slot and is shown now. Day and night keeps its schedule instead: the
 * variant shows at the next sunrise or sunset that reaches its appearance.
 */
export function modeForPickedVariant(
  mode: MobileThemeMode,
  shown: MobileThemeAppearance,
  variant: MobileThemeAppearance,
): MobileThemeMode | null {
  return mode === "day-night" || shown === variant ? null : variant;
}
