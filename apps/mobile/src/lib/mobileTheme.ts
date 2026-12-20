/**
 * The app's own copy of Noli's mobile theme module (section 9.1 of .noli-port/PORT-PLAN.md,
 * enabler 3): Evergruv is the default, and upstream's palette and Android's Material You are not
 * offered. The rest follows `noli:packages/shared/src/mobileTheme.ts`.
 */
import {
  BUILT_IN_THEME_IDS,
  BUILT_IN_THEMES,
  EVERGRUV_THEME,
  getThemeColorsForAppearance,
  type BuiltInThemeId,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeSignal,
} from "@noli/shared/themePalettes";
import { type ThemePreviewColors } from "@noli/shared/themePreview";

export const DEFAULT_MOBILE_THEME_ID = "evergruv" satisfies BuiltInThemeId;
export const MOBILE_THEME_IDS = BUILT_IN_THEME_IDS;
/** An installed Open VSX variant: `openvsx:<extension id>/<variant label>`. */
export type InstalledThemeId = `openvsx:${string}`;
export type MobileThemeId = BuiltInThemeId | InstalledThemeId;
export type MobileThemeAppearance = ThemeAppearance;

/**
 * The installed themes as the resolvers read them; `features/settings/appearance/openvsx/store.ts`
 * reads them from the `themes` preference. An installed variant has one appearance.
 */
export interface InstalledThemeLookup {
  appearanceOf(id: InstalledThemeId): MobileThemeAppearance | null;
  paletteOf(id: InstalledThemeId): {
    readonly colors: ThemeColors;
    readonly signal: ThemeSignal;
    /** xterm's 16 ANSI colours, null where the theme sets none. */
    readonly ansi: readonly (string | null)[];
  } | null;
}

export const NO_INSTALLED_THEMES: InstalledThemeLookup = {
  appearanceOf: () => null,
  paletteOf: () => null,
};
/** `day-night` picks light or dark from daylight estimated for the device's time zone. */
export type MobileThemeMode = MobileThemeAppearance | "system" | "day-night";
export type MobileThemeIds = Readonly<Record<MobileThemeAppearance, MobileThemeId>>;

export const MOBILE_THEME_OPTIONS: ReadonlyArray<{
  readonly id: MobileThemeId;
  readonly label: string;
}> = BUILT_IN_THEMES.map((theme) => ({ id: theme.id as MobileThemeId, label: theme.label }));

export type MobileThemeVariable = keyof ReturnType<typeof createMobileThemeVariables>;
export type MobileThemeVariables = Readonly<Record<MobileThemeVariable, string>>;

export function isInstalledThemeId(value: unknown): value is InstalledThemeId {
  return typeof value === "string" && value.startsWith("openvsx:");
}

export function isBuiltInThemeId(value: unknown): value is BuiltInThemeId {
  return typeof value === "string" && (MOBILE_THEME_IDS as readonly string[]).includes(value);
}

/**
 * Whether `value` names a theme this device has: a built-in, or an installed variant. For a light
 * or dark slot the variant must be of that appearance, so its colours match the scheme around it.
 */
export function isAvailableMobileThemeId(
  value: unknown,
  installed: InstalledThemeLookup,
  appearance?: MobileThemeAppearance,
): value is MobileThemeId {
  if (isBuiltInThemeId(value)) return true;
  const own = isInstalledThemeId(value) ? installed.appearanceOf(value) : null;
  return own !== null && (appearance === undefined || own === appearance);
}

function normalizeMobileThemeId(
  value: unknown,
  installed: InstalledThemeLookup,
  appearance: MobileThemeAppearance,
): MobileThemeId {
  return isAvailableMobileThemeId(value, installed, appearance) ? value : DEFAULT_MOBILE_THEME_ID;
}

export function isMobileThemeMode(value: unknown): value is MobileThemeMode {
  return value === "light" || value === "dark" || value === "system" || value === "day-night";
}

export function normalizeMobileThemeMode(value: unknown): MobileThemeMode {
  return isMobileThemeMode(value) ? value : "system";
}

/**
 * The appearance a mode shows: System's is the OS's, Day and night's the daylight estimate's.
 * Without an estimate yet, Day and night shows the OS's, which it has set to the estimate.
 */
export function resolveMobileThemeAppearance(
  mode: MobileThemeMode,
  system: MobileThemeAppearance,
  daylight: { readonly dark: boolean } | null,
): MobileThemeAppearance {
  if (mode === "system") return system;
  if (mode === "day-night") return daylight === null ? system : daylight.dark ? "dark" : "light";
  return mode;
}

interface ShownAppearance {
  readonly themeMode: MobileThemeMode;
  readonly themeAppearance: MobileThemeAppearance;
}

/**
 * Whether the native scheme must be set again: first, when the mode changes, and at sunrise and
 * sunset within Day and night. Under System the OS flips it, so the app never forces it then.
 */
export function nativeSchemeChanges(
  previous: ShownAppearance | null,
  next: ShownAppearance,
): boolean {
  return (
    previous === null ||
    previous.themeMode !== next.themeMode ||
    (next.themeMode === "day-night" && previous.themeAppearance !== next.themeAppearance)
  );
}

/** Each slot's theme; a removed or mismatched installed variant falls back to the default. */
export function resolveMobileThemeIds(
  preferences: {
    readonly themeId?: unknown;
    readonly lightThemeId?: unknown;
    readonly darkThemeId?: unknown;
  },
  installed: InstalledThemeLookup = NO_INSTALLED_THEMES,
): MobileThemeIds {
  const slot = (value: unknown, appearance: MobileThemeAppearance) =>
    normalizeMobileThemeId(
      value === undefined ? preferences.themeId : value,
      installed,
      appearance,
    );
  return {
    light: slot(preferences.lightThemeId, "light"),
    dark: slot(preferences.darkThemeId, "dark"),
  };
}

export function createMobileThemeSelectionPatch(
  themeIds: MobileThemeIds,
  activeAppearance: MobileThemeAppearance,
  selectedAppearance: MobileThemeAppearance,
  value: MobileThemeId,
) {
  const nextThemeIds: MobileThemeIds = {
    light: selectedAppearance === "light" ? value : themeIds.light,
    dark: selectedAppearance === "dark" ? value : themeIds.dark,
  };
  return {
    lightThemeId: nextThemeIds.light,
    darkThemeId: nextThemeIds.dark,
    themeId: nextThemeIds[activeAppearance],
  };
}

export function createMobileThemePairPatch(value: MobileThemeId) {
  return {
    lightThemeId: value,
    darkThemeId: value,
    themeId: value,
  };
}

const OKLCH_PATTERN = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+(-?[\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/;

function linearToSrgb(value: number): number {
  const converted = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, converted)) * 255);
}

function oklabToLinearSrgb(lightness: number, a: number, b: number) {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ] as const;
}

function oklabToSrgb(lightness: number, a: number, b: number) {
  const [red, green, blue] = oklabToLinearSrgb(lightness, a, b);
  return [linearToSrgb(red), linearToSrgb(green), linearToSrgb(blue)] as const;
}

/** React Native does not accept OKLCH ColorValues, so palettes cross the app boundary as sRGB. */
export function themeColorToNativeColor(value: string): string {
  const match = OKLCH_PATTERN.exec(value);
  if (!match) return value;

  const lightness = Number(match[1]);
  const chroma = Number(match[2]);
  const hue = (Number(match[3]) * Math.PI) / 180;
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  const [red, green, blue] = oklabToSrgb(lightness, chroma * Math.cos(hue), chroma * Math.sin(hue));

  return alpha < 1
    ? `rgba(${red}, ${green}, ${blue}, ${Number(alpha.toFixed(4))})`
    : `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function nativeColors(colors: ThemeColors): ThemeColors {
  return Object.fromEntries(
    Object.entries(colors).map(([role, color]) => [role, themeColorToNativeColor(color)]),
  ) as ThemeColors;
}

function withAlpha(color: string, alpha: number): string {
  const hex = color.startsWith("#") ? color.slice(1) : "";
  if (hex.length !== 6) return color;
  const [red, green, blue] = [0, 2, 4].map((offset) =>
    Number.parseInt(hex.slice(offset, offset + 2), 16),
  );
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function rgbChannels(color: string): readonly [number, number, number] | null {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/i.exec(color);
  if (!match) return null;
  const [, red = "0", green = "0", blue = "0"] = match;
  return [Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16)];
}

/** Native chips require opaque hex; flatten translucent roles. */
export function flattenThemeColor(color: string, surface: string): string {
  const alphaHex = /^#([\da-f]{6})([\da-f]{2})$/i.exec(color);
  if (alphaHex) {
    const channels = rgbChannels(color)!;
    return flattenThemeColor(
      `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${Number.parseInt(alphaHex[2]!, 16) / 255})`,
      surface,
    );
  }
  const match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(
    color.trim(),
  );
  if (!match) return color;
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  const behind = rgbChannels(surface) ?? [0, 0, 0];
  const channels = [match[1], match[2], match[3]].map((channel, index) =>
    Math.max(0, Math.min(255, Math.round(Number(channel) * alpha + behind[index]! * (1 - alpha)))),
  );
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function srgbToLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function srgbToOklab(channels: readonly [number, number, number]) {
  const [red = 0, green = 0, blue = 0] = channels.map(srgbToLinear);
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as const;
}

function relativeLuminance(channels: readonly [number, number, number]): number {
  const [red, green, blue] = channels.map(srgbToLinear);
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

export function isDarkThemeColor(color: string): boolean {
  const channels = rgbChannels(color);
  return channels !== null && relativeLuminance(channels) < 0.18;
}

function contrastRatio(
  first: readonly [number, number, number],
  second: readonly [number, number, number],
): number {
  const firstLuminance = relativeLuminance(first);
  const secondLuminance = relativeLuminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

export function themeColorContrastRatio(first: string, second: string): number {
  const firstChannels = rgbChannels(first);
  const secondChannels = rgbChannels(second);
  return firstChannels && secondChannels ? contrastRatio(firstChannels, secondChannels) : 1;
}

export function themeColorWithContrast(
  accent: string,
  surface: string | ReadonlyArray<string>,
  minimum = 4.5,
): string {
  const accentChannels = rgbChannels(accent);
  const surfaceChannels = (typeof surface === "string" ? [surface] : surface)
    .map(rgbChannels)
    .filter((channels) => channels !== null);
  const minimumContrast = (channels: readonly [number, number, number]) =>
    Math.min(...surfaceChannels.map((surface) => contrastRatio(channels, surface)));
  if (
    !accentChannels ||
    surfaceChannels.length === 0 ||
    minimumContrast(accentChannels) >= minimum
  ) {
    return accent;
  }

  const black = [0, 0, 0] as const;
  const white = [255, 255, 255] as const;
  const target = minimumContrast(black) >= minimumContrast(white) ? black : white;
  let readable: readonly [number, number, number] = target;
  let lowerAmount = 0;
  let upperAmount = 1;
  for (let index = 0; index < 12; index += 1) {
    const amount = (lowerAmount + upperAmount) / 2;
    const candidate: readonly [number, number, number] = [
      Math.round(accentChannels[0] + (target[0] - accentChannels[0]) * amount),
      Math.round(accentChannels[1] + (target[1] - accentChannels[1]) * amount),
      Math.round(accentChannels[2] + (target[2] - accentChannels[2]) * amount),
    ];
    if (minimumContrast(candidate) >= minimum) {
      readable = candidate;
      upperAmount = amount;
    } else {
      lowerAmount = amount;
    }
  }
  return `#${readable.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Unlike `themeColorWithContrast`, which blends toward black or white and greys the color out,
 * this moves only OKLCH lightness and takes the most chroma sRGB allows at each step, so a vivid
 * accent stays vivid at the contrast it needs.
 */
export function themeAccentWithContrast(
  accent: string,
  surfaces: ReadonlyArray<string>,
  minimum = 4.5,
): string {
  const accentChannels = rgbChannels(accent);
  const surfaceChannels = surfaces.map(rgbChannels).filter((channels) => channels !== null);
  const minimumContrast = (channels: readonly [number, number, number]) =>
    Math.min(...surfaceChannels.map((surface) => contrastRatio(channels, surface)));
  if (
    !accentChannels ||
    surfaceChannels.length === 0 ||
    minimumContrast(accentChannels) >= minimum
  ) {
    return accent;
  }

  const [lightness, a, b] = srgbToOklab(accentChannels);
  const hue = Math.atan2(b, a);
  const inGamut = (channels: ReadonlyArray<number>) =>
    channels.every((channel) => channel >= -1e-4 && channel <= 1 + 1e-4);
  const mostVivid = (stepLightness: number) => {
    let chroma = 0;
    let lower = 0;
    let upper = Math.max(Math.hypot(a, b), 0.2);
    for (let index = 0; index < 20; index += 1) {
      const candidate = (lower + upper) / 2;
      if (
        inGamut(
          oklabToLinearSrgb(stepLightness, candidate * Math.cos(hue), candidate * Math.sin(hue)),
        )
      ) {
        chroma = candidate;
        lower = candidate;
      } else {
        upper = candidate;
      }
    }
    return oklabToSrgb(stepLightness, chroma * Math.cos(hue), chroma * Math.sin(hue));
  };

  const lighten = minimumContrast([255, 255, 255]) >= minimumContrast([0, 0, 0]);
  const step = lighten ? 0.002 : -0.002;
  for (let next = lightness; lighten ? next <= 1 : next >= 0; next += step) {
    const candidate = mostVivid(next);
    if (minimumContrast(candidate) >= minimum) {
      return `#${candidate.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return lighten ? "#ffffff" : "#000000";
}

export function themeColorWithAlpha(color: string, alpha: number): string {
  const channels = rgbChannels(color);
  if (channels) {
    return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(color);
  return rgb ? `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})` : color;
}

/*
 * A port of the desktop's ink solver (themeInkOn and its helpers in noli/apps/web/src/themePalette.ts):
 * it moves only OKLCH lightness, keeps chroma in sRGB and measures surfaces painted on the canvas.
 * designLanguage.golden.test.ts pins its output to the desktop's, theme by theme.
 */
type InkOklch = { readonly L: number; readonly C: number; readonly h: number };
type InkRgb = { readonly r: number; readonly g: number; readonly b: number };

const INK_WHITE: InkRgb = { r: 255, g: 255, b: 255 };
const INK_BLACK: InkRgb = { r: 0, g: 0, b: 0 };

function inkChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function inkRgbToOklch(color: InkRgb): InkOklch {
  const r = inkChannelToLinear(color.r);
  const g = inkChannelToLinear(color.g);
  const b = inkChannelToLinear(color.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180) / Math.PI };
}

/** A literal theme colour (hex, rgb() or oklch()) as OKLCH and alpha. */
function parseInkColor(value: string): { color: InkOklch; alpha: number } | null {
  const input = value.trim();
  const oklch = OKLCH_PATTERN.exec(input);
  if (oklch) {
    return {
      color: {
        L: Math.min(1, Math.max(0, Number(oklch[1]))),
        C: Math.max(0, Number(oklch[2])),
        h: Number(oklch[3]),
      },
      alpha: oklch[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(oklch[4]))),
    };
  }
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(input)?.[1];
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(
    input,
  );
  let channels: readonly number[] | null = null;
  let alpha = 1;
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    channels = [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16));
    if (full.length === 8) alpha = Number.parseInt(full.slice(6, 8), 16) / 255;
  } else if (rgb) {
    channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (rgb[4] !== undefined) alpha = Number(rgb[4]);
  }
  if (!channels) return null;
  const [r = 0, g = 0, b = 0] = channels;
  const { L, C, h } = inkRgbToOklch({ r, g, b });
  return {
    color: { L: Math.min(1, Math.max(0, L)), C, h },
    alpha: Math.min(1, Math.max(0, alpha)),
  };
}

function inkOklchToLinear({ L, C, h }: InkOklch) {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const bb = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

function inkToSrgbGamut(color: InkOklch): InkOklch {
  const inGamut = (C: number) => {
    const linear = inkOklchToLinear({ ...color, C });
    return [linear.r, linear.g, linear.b].every(
      (channel) => channel >= -0.0001 && channel <= 1.0001,
    );
  };
  if (inGamut(color.C)) return color;
  let low = 0;
  let high = color.C;
  const resolution = 0.000001;
  const steps = Math.max(
    1,
    Math.ceil(Math.log2(Math.max(color.C, resolution)) - Math.log2(resolution)),
  );
  for (let step = 0; step < steps; step += 1) {
    const mid = (low + high) / 2;
    if (inGamut(mid)) low = mid;
    else high = mid;
  }
  return { ...color, C: low };
}

function inkOklchToRgb(color: InkOklch, round = true): InkRgb {
  const linear = inkOklchToLinear(inkToSrgbGamut(color));
  const toSrgb = (channel: number) => {
    const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
    const srgb = Math.min(1, Math.max(0, c)) * 255;
    return round ? Math.round(srgb) : srgb;
  };
  return { r: toSrgb(linear.r), g: toSrgb(linear.g), b: toSrgb(linear.b) };
}

function inkLuminance(color: InkRgb): number {
  const linearize = (channel: number) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b);
}

function inkContrast(first: InkRgb, second: InkRgb): number {
  const a = inkLuminance(first);
  const b = inkLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function inkHex(color: InkRgb): string {
  return `#${[color.r, color.g, color.b]
    .map((channel) =>
      Math.round(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function solveInkLightness(
  base: InkOklch,
  against: ReadonlyArray<InkRgb>,
  minContrast: number,
  direction: "lighter" | "darker",
): InkOklch {
  const contrastOf = (color: InkOklch) =>
    Math.min(...against.map((surface) => inkContrast(inkOklchToRgb(color), surface)));
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  let candidate = { ...base };
  if (contrastOf(candidate) >= minContrast) return candidate;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    candidate = { ...base, L: mid };
    if (contrastOf(candidate) >= minContrast) {
      if (direction === "lighter") high = mid;
      else low = mid;
    } else if (direction === "lighter") low = mid;
    else high = mid;
  }
  return { ...base, L: direction === "lighter" ? high : low };
}

/** CSS paints surfaces from their unrounded OKLCH, so measure them unrounded. */
function paintedInkSurfaces(colors: ThemeColors) {
  const parsedCanvas = parseInkColor(colors.canvas);
  const canvas = parsedCanvas ? inkOklchToRgb(parsedCanvas.color, false) : INK_WHITE;
  const onCanvas = (value: string): InkRgb => {
    const parsed = parseInkColor(value);
    if (!parsed) return canvas;
    const over = inkOklchToRgb(parsed.color, false);
    return {
      r: canvas.r + (over.r - canvas.r) * parsed.alpha,
      g: canvas.g + (over.g - canvas.g) * parsed.alpha,
      b: canvas.b + (over.b - canvas.b) * parsed.alpha,
    };
  };
  return { canvas, onCanvas };
}

/** `color` with only its lightness moved until it reaches `minContrast` on every surface. */
function inkOn(color: string, surfaces: ReadonlyArray<InkRgb>, minContrast: number): string | null {
  const parsed = parseInkColor(color);
  if (!parsed) return null;
  const contrastOnSurfaces = (candidate: InkRgb) =>
    Math.min(...surfaces.map((surface) => inkContrast(candidate, surface)));
  const blackContrast = contrastOnSurfaces(INK_BLACK);
  const whiteContrast = contrastOnSurfaces(INK_WHITE);
  const solved = solveInkLightness(
    parsed.color,
    surfaces,
    Math.min(minContrast, Math.max(blackContrast, whiteContrast)),
    blackContrast >= whiteContrast ? "darker" : "lighter",
  );
  return inkHex(inkOklchToRgb(solved));
}

/** The candidate with the most contrast on `fill`: the first that reaches 4.5:1. */
function readableOnFill(fill: string, candidates: ReadonlyArray<string>): string | null {
  const parsedFill = parseInkColor(fill);
  if (!parsedFill) return null;
  let best: { color: string; contrast: number } | null = null;
  for (const candidate of candidates) {
    const parsed = parseInkColor(candidate);
    if (!parsed) continue;
    const contrast = inkContrast(inkOklchToRgb(parsed.color), inkOklchToRgb(parsedFill.color));
    if (contrast >= 4.5) return candidate;
    if (!best || contrast > best.contrast) best = { color: candidate, contrast };
  }
  return best?.color ?? null;
}

/**
 * The instrument tokens of Noli's design language (noli/docs/internals/11_design-language.md,
 * "Lit means live"), as the desktop derives them for a theme. designLanguage.golden.test.ts pins
 * these numbers to noli/apps/web/src/index.css.
 */
export const INSTRUMENT_UNLIT_ALPHA: Readonly<Record<MobileThemeAppearance, number>> = {
  light: 0.17,
  dark: 0.13,
};
/** Glow strength: off in light, on in dark, and a theme's `signal.glow` wins. */
export const INSTRUMENT_GLOW_DEFAULT: Readonly<Record<MobileThemeAppearance, number>> = {
  light: 0,
  dark: 1,
};
/** The hard floating shadow, `4px 4px 0`: the foreground at 9% (with a faint soft drop) in light, black at 55% in dark. */
export const FLOATING_SHADOW = {
  offset: 4,
  light: { foregroundAlpha: 0.09, soft: "0 1px 2px rgba(0, 0, 0, 0.06)" },
  dark: { blackAlpha: 0.55 },
} as const;

function instrumentVariables(
  colors: ThemeColors,
  c: ThemeColors,
  appearance: MobileThemeAppearance,
  signal: ThemeSignal | undefined,
) {
  const { canvas, onCanvas } = paintedInkSurfaces(colors);
  const surfaces = [canvas, onCanvas(colors.surface)];
  // Lit labels also sit on the sidebar when it has the canvas's polarity, as on the desktop.
  const isDark = (color: InkRgb) => inkLuminance(color) < 0.179;
  const sidebar = onCanvas(colors.sidebar);
  const litSurfaces = isDark(sidebar) === isDark(canvas) ? [...surfaces, sidebar] : surfaces;
  const litForeground = readableOnFill(colors.accent, [
    colors.accentForeground,
    colors.canvas,
    colors.text,
    "#000000",
    "#ffffff",
  ]);
  const offset = `${FLOATING_SHADOW.offset}px ${FLOATING_SHADOW.offset}px 0`;
  return {
    "--color-instrument-lit": c.accent,
    "--color-instrument-lit-ink": inkOn(colors.accent, litSurfaces, 4.5) ?? c.accent,
    "--color-instrument-lit-foreground": litForeground
      ? themeColorToNativeColor(litForeground)
      : c.accentForeground,
    // A non-text indicator, so 3:1 (WCAG 1.4.11).
    "--color-instrument-focus": inkOn(colors.focus, surfaces, 3) ?? c.focus,
    "--color-instrument-warn": c.warning,
    "--color-instrument-hot": c.error,
    "--color-instrument-dim": c.textMuted,
    "--color-instrument-unlit": themeColorWithAlpha(c.text, INSTRUMENT_UNLIT_ALPHA[appearance]),
    "--glow": String(signal?.glow ?? INSTRUMENT_GLOW_DEFAULT[appearance]),
    "--shadow-floating":
      appearance === "dark"
        ? `${offset} rgba(0, 0, 0, ${FLOATING_SHADOW.dark.blackAlpha})`
        : `${offset} ${themeColorWithAlpha(c.text, FLOATING_SHADOW.light.foregroundAlpha)}, ${FLOATING_SHADOW.light.soft}`,
  };
}

/** The web's stock success and info text inks, for themes without a signal block. */
const STANDARD_SIGNAL_INKS: Readonly<
  Record<MobileThemeAppearance, Readonly<{ ok: string; info: string }>>
> = {
  light: { ok: "#007a55", info: "#1447e6" },
  dark: { ok: "#00d492", info: "#51a2ff" },
};

export function createMobileThemeVariables(
  colors: ThemeColors,
  appearance: MobileThemeAppearance,
  groupedCardColor = colors.surface,
  prominentAction: readonly [string, string] = [colors.text, colors.canvas],
  signal?: ThemeSignal,
) {
  const c = nativeColors(colors);
  const standardSignal = STANDARD_SIGNAL_INKS[appearance];
  const groupedCard = themeColorToNativeColor(groupedCardColor);
  const textSurfaces = [
    c.canvas,
    c.surface,
    c.surfaceRaised,
    c.chrome,
    c.sidebar,
    c.secondary,
    groupedCard,
  ];
  return {
    "--color-screen": c.canvas,
    // Noli's surfaces are opaque: nothing app-drawn lets the content show through.
    "--color-sheet": c.chrome,
    "--color-sheet-solid": c.chrome,
    "--color-card": c.surface,
    "--color-grouped-card": groupedCard,
    "--color-card-alt": c.surfaceRaised,
    "--color-card-translucent": c.surface,
    "--color-thread-canvas": c.canvas,
    "--color-thread-selected": c.sidebarRowActive,
    "--color-thread-selected-foreground": themeColorWithContrast(
      c.sidebarForeground,
      c.sidebarRowActive,
    ),
    "--color-thread-selected-foreground-muted": themeColorWithContrast(
      c.sidebarMutedForeground,
      c.sidebarRowActive,
    ),
    "--color-thread-hover": c.sidebarRowHover,
    "--color-row-hover": c.toolbarControlHover,
    "--color-composer-panel": c.canvas,
    "--color-composer-surface": groupedCard,
    "--color-composer-border": themeColorWithAlpha(
      c.border,
      groupedCard === c.surface ? (appearance === "dark" ? 0.46 : 0.54) : 0.8,
    ),
    "--color-foreground": c.text,
    "--color-foreground-secondary": themeColorWithContrast(c.textMuted, textSurfaces),
    "--color-foreground-muted": themeColorWithContrast(c.mutedForeground, textSurfaces),
    "--color-foreground-tertiary": c.secondaryLabel,
    "--color-border": c.border,
    "--color-focus": c.focus,
    "--color-border-subtle": withAlpha(c.border, 0.7),
    "--color-separator": withAlpha(c.border, 0.55),
    "--color-subtle": c.muted,
    "--color-subtle-strong": c.secondary,
    "--color-inline-skill-background": c.accentSurface,
    "--color-inline-skill-border": withAlpha(c.accent, 0.42),
    "--color-inline-skill-foreground": c.accentSurfaceForeground,
    "--color-primary": c.messageAction,
    "--color-prominent-action": themeColorToNativeColor(prominentAction[0]),
    "--color-prominent-action-foreground": themeColorWithContrast(
      themeColorToNativeColor(prominentAction[1]),
      themeColorToNativeColor(prominentAction[0]),
    ),
    // Readable on its fill in every palette (Evergruv light's green would not be otherwise).
    "--color-primary-foreground": themeColorWithContrast(
      c.messageActionForeground,
      c.messageAction,
    ),
    "--color-primary-text": themeColorWithContrast(c.messageAction, textSurfaces),
    "--color-primary-shadow": "#000000",
    "--color-secondary": c.secondary,
    "--color-secondary-foreground": themeColorWithContrast(c.secondaryForeground, c.secondary),
    "--color-secondary-border": c.border,
    "--color-switch-active-track": c.messageAction,
    // A thumb is a control, so 3:1 on its track is enough.
    "--color-switch-active-thumb": themeColorWithContrast(
      c.messageActionForeground,
      c.messageAction,
      3,
    ),
    "--color-switch-inactive-track": c.secondary,
    "--color-switch-inactive-thumb": c.mutedForeground,
    "--color-warning": c.warningSurface,
    "--color-warning-border": withAlpha(c.warning, 0.32),
    "--color-warning-foreground": themeColorWithContrast(c.warningForeground, c.warningSurface),
    "--color-danger": c.errorSurface,
    "--color-danger-border": withAlpha(c.error, 0.32),
    "--color-danger-foreground": themeColorWithContrast(c.errorForeground, c.errorSurface),
    "--color-success": themeAccentWithContrast(
      themeColorToNativeColor(signal?.ok ?? standardSignal.ok),
      [c.canvas, c.surface],
    ),
    "--color-info": themeAccentWithContrast(
      themeColorToNativeColor(signal?.info ?? standardSignal.info),
      [c.canvas, c.surface],
    ),
    "--color-update": c.updateSurface,
    "--color-update-foreground": c.updateForeground,
    "--color-input": c.surface,
    "--color-input-border": c.input,
    "--color-sidebar-search": c.sidebarControlSurface,
    "--color-placeholder": themeColorWithContrast(c.placeholder, textSurfaces),
    "--color-icon": c.text,
    "--color-icon-muted": c.iconMuted,
    "--color-icon-subtle": c.secondaryLabel,
    "--color-header": c.toolbar,
    "--color-header-foreground": c.toolbarForeground,
    "--color-header-border": c.toolbarBorder,
    "--color-glass-surface": flattenThemeColor(c.surfaceOverlay, c.canvas),
    "--color-glass-fallback": groupedCard,
    "--color-glass-tint": withAlpha(c.surfaceOverlay, 0.22),
    "--color-status-bar": c.canvas,
    "--color-md-body": c.text,
    "--color-md-strong": c.text,
    "--color-md-link": themeColorWithContrast(c.messageAction, c.canvas),
    "--color-md-blockquote-border": c.border,
    "--color-md-blockquote-bg": c.muted,
    "--color-md-code-bg": c.codeBackground,
    "--color-md-code-text": c.codeForeground,
    "--color-md-user-code-bg": withAlpha(c.messageForeground, 0.18),
    "--color-md-user-code-text": c.messageForeground,
    "--color-md-user-fence-bg": withAlpha("#000000", appearance === "dark" ? 0.28 : 0.16),
    "--color-md-user-fence-text": c.messageForeground,
    "--color-md-hr": c.border,
    "--color-user-bubble": c.messageSurface,
    "--color-user-bubble-foreground": c.messageForeground,
    "--color-user-bubble-foreground-muted": withAlpha(c.messageForeground, 0.78),
    "--color-user-bubble-skill-foreground": themeColorWithContrast(
      c.messageAction,
      c.messageSurface,
    ),
    "--color-backdrop": withAlpha("#000000", appearance === "dark" ? 0.48 : 0.22),
    "--color-drawer": c.sidebar,
    "--color-drawer-foreground": themeColorWithContrast(c.sidebarForeground, [
      c.sidebar,
      c.sidebarRowHover,
    ]),
    "--color-drawer-foreground-muted": themeColorWithContrast(c.sidebarMutedForeground, [
      c.sidebar,
      c.sidebarRowHover,
    ]),
    "--color-drawer-border": c.sidebarBorder,
    "--color-drawer-shadow": withAlpha("#000000", appearance === "dark" ? 0.32 : 0.12),
    "--color-dot-separator": withAlpha(c.textMuted, 0.35),
    "--color-wordmark": c.text,
    "--color-chevron": withAlpha(c.textMuted, 0.42),
    ...instrumentVariables(colors, c, appearance, signal),
  };
}

/** An installed variant's colours, or a built-in's (the default's for an id not installed). */
export function getMobileThemeColors(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  installed: InstalledThemeLookup = NO_INSTALLED_THEMES,
): ThemeColors {
  const palette = isInstalledThemeId(themeId) ? installed.paletteOf(themeId) : null;
  if (palette) return palette.colors;
  const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === themeId) ?? EVERGRUV_THEME;
  return getThemeColorsForAppearance(theme, appearance) ?? theme.colors;
}

function getMobileThemeSignal(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
): ThemeSignal | undefined {
  const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === themeId) ?? EVERGRUV_THEME;
  return getThemeColorsForAppearance(theme, appearance) ? theme.signal?.[appearance] : undefined;
}

export function getMobileThemeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  installed: InstalledThemeLookup = NO_INSTALLED_THEMES,
): MobileThemeVariables {
  const own = isInstalledThemeId(themeId) ? installed.appearanceOf(themeId) : null;
  const palette = isInstalledThemeId(themeId) ? installed.paletteOf(themeId) : null;
  if (own && palette) {
    // An installed variant brings its own appearance, which picks the scheme it is drawn in.
    const { colors, signal } = palette;
    return createMobileThemeVariables(
      colors,
      own,
      colors.muted,
      [colors.messageAction, colors.messageActionForeground],
      signal,
    );
  }
  const colors = getMobileThemeColors(themeId, appearance);
  const groupedCard =
    themeId === "noli-chat"
      ? appearance === "light"
        ? colors.toolbarControl
        : colors.surface
      : colors.muted;
  return createMobileThemeVariables(
    colors,
    appearance,
    groupedCard,
    themeId === "noli-chat"
      ? appearance === "dark"
        ? [colors.messageActionForeground, colors.messageAction]
        : undefined
      : [colors.messageAction, colors.messageActionForeground],
    getMobileThemeSignal(themeId, appearance),
  );
}

export function getMobileThemePreviewColors(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
): ThemePreviewColors {
  const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === themeId) ?? EVERGRUV_THEME;
  const colors = getThemeColorsForAppearance(theme, appearance) ?? theme.colors;
  return {
    canvas: themeColorToNativeColor(colors.canvas),
    accent: themeColorToNativeColor(colors.accent),
    messageAction: themeColorToNativeColor(colors.messageAction),
  };
}
