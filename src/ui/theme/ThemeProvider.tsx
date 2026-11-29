import {
  evergruvTheme,
  terminalVariantFor,
  type Appearance,
} from "@melonsmasher/noli-presentation/themes";
import * as SystemUI from "expo-system-ui";
import { createContext, use, useEffect, useMemo, type ReactNode } from "react";
import { useColorScheme } from "react-native";

import { toRecord, type ThemeRecord, type ThemeRecordVariant } from "./record";
import { mobileColorsFor, type MobileColors } from "./roles";
import { terminalPaletteFor, type TerminalPalette } from "./terminal";

export interface AppTheme {
  /** `publisher.name`, as on Open VSX. */
  readonly themeId: string;
  readonly themeName: string;
  /** Label of the variant on screen. */
  readonly variantLabel: string;
  readonly appearance: Appearance;
  readonly colors: MobileColors;
  /** Always from a dark variant, like desktop (`terminalVariantFor`). */
  readonly terminal: TerminalPalette;
}

/**
 * Evergruv is the only bundled theme (fixed decision), read from the package's
 * extension files like an Open VSX install; parsed once per process.
 */
export const BUNDLED_THEME: ThemeRecord = toRecord(evergruvTheme());

/** Saved variant labels per appearance (desktop's light/dark slots). */
export interface ThemeSlots {
  readonly light?: string | null;
  readonly dark?: string | null;
}

/**
 * The variant each appearance uses (desktop `slots`): the saved label of that
 * appearance, else its first variant; a single-appearance theme fills both.
 */
export function slotsFor(
  theme: ThemeRecord,
  saved: ThemeSlots = {},
): Record<Appearance, ThemeRecordVariant> {
  const slot = (appearance: Appearance) =>
    theme.variants.find((v) => v.appearance === appearance && v.label === saved[appearance]) ??
    theme.variants.find((v) => v.appearance === appearance);
  const light = slot("light");
  const dark = slot("dark");
  const only = light ?? dark;
  if (!only) throw new Error(`${theme.id} has no variants`);
  return { light: light ?? only, dark: dark ?? only };
}

/** The variant an appearance shows. */
export function variantFor(
  theme: ThemeRecord,
  appearance: Appearance,
  saved?: ThemeSlots,
): ThemeRecordVariant {
  return slotsFor(theme, saved)[appearance];
}

/** The terminal's variant: the dark slot, or Evergruv dark for a light-only theme. */
export function terminalVariantOf(theme: ThemeRecord, saved?: ThemeSlots): ThemeRecordVariant {
  const dark = slotsFor(theme, saved).dark;
  // terminalVariantFor returns one of the variants it is given, all records here.
  return terminalVariantFor(dark, BUNDLED_THEME) as ThemeRecordVariant;
}

const ThemeContext = createContext<AppTheme | null>(null);

export interface ThemeProviderProps {
  /** Any theme record, including one installed from Open VSX; defaults to Evergruv. */
  readonly theme?: ThemeRecord;
  /** Overrides the system appearance (appearance modes, previews, render tests). */
  readonly appearance?: Appearance;
  /** Which light and dark variants to use; defaults to each appearance's first. */
  readonly slots?: ThemeSlots;
  readonly children: ReactNode;
}

/**
 * Typed theme context. A new theme,
 * variant or appearance recomputes the roles once and repaints every consumer
 * in the same commit.
 */
export function ThemeProvider({
  theme = BUNDLED_THEME,
  appearance: forced,
  slots,
  children,
}: ThemeProviderProps) {
  const system = useColorScheme();
  // A provider inside another (Appearance's light and dark previews) only
  // themes its subtree.
  const isRoot = use(ThemeContext) === null;
  const appearance: Appearance = forced ?? (system === "light" ? "light" : "dark");
  const light = slots?.light ?? null;
  const dark = slots?.dark ?? null;
  const value = useMemo<AppTheme>(() => {
    const saved = { light, dark };
    const variant = variantFor(theme, appearance, saved);
    return {
      themeId: theme.id,
      themeName: theme.name,
      variantLabel: variant.label,
      appearance: variant.appearance,
      colors: mobileColorsFor(variant),
      terminal: terminalPaletteFor(terminalVariantOf(theme, saved)),
    };
  }, [theme, appearance, light, dark]);

  // The native root view shows through during transitions and behind sheets.
  // It belongs to the whole app (Expo sets the window and root view), so only
  // the root provider sets it.
  useEffect(() => {
    if (isRoot) void SystemUI.setBackgroundColorAsync(value.colors.screen);
  }, [isRoot, value.colors.screen]);

  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): AppTheme {
  const theme = use(ThemeContext);
  if (!theme) throw new Error("useTheme must be used inside ThemeProvider");
  return theme;
}

/**
 * Memoized StyleSheet factory: styles are built once per colour set and shared
 * by every component using the hook.
 */
export function makeStyles<T>(factory: (colors: MobileColors) => T): () => T {
  const cache = new WeakMap<MobileColors, T>();
  return function useStyles() {
    const { colors } = useTheme();
    let styles = cache.get(colors);
    if (styles === undefined) {
      styles = factory(colors);
      cache.set(colors, styles);
    }
    return styles;
  };
}
