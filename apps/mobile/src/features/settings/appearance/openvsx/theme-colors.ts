// An installed VS Code variant as Noli's 61 colour roles. The derivation follows the desktop's
// import (createVividThemeColors in noli:apps/web/src/themePalette.ts and parseVsCodeThemeFile in
// vscodeThemeImport.ts); roles a theme does not set are derived from its canvas and accent.
import {
  NOLI_CODE_DARK_THEME_COLORS,
  NOLI_CODE_LIGHT_THEME_COLORS,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeSignal,
} from "@noli/shared/themePalettes";

import type { ThemeVariant } from "./core";
import { ANSI_KEYS, isDark, luminance, parseColor, type Rgba } from "./palette";

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}
interface Oklch {
  readonly L: number;
  readonly C: number;
  readonly h: number;
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };
/** The desktop's tinted near-white and near-black inks for fills. */
const LIGHT_INK: Rgb = { r: 255, g: 250, b: 255 };
const DARK_INK: Rgb = { r: 36, g: 21, b: 35 };
/** The muted-text contrast the stock palettes have on their canvases. */
const MUTED_CONTRAST = { light: 4.705, dark: 5.082 } as const;
/** The stock status colours, for a theme that sets none. */
const STANDARD_STATUS = {
  light: { error: "#fb2c36", errorInk: "#c10007", warning: "#fe9a00", warningInk: "#bb4d00" },
  dark: { error: "#fb414a", errorInk: "#ff6467", warning: "#fe9a00", warningInk: "#ffb900" },
} as const;

const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({
  r: a.r + (b.r - a.r) * t,
  g: a.g + (b.g - a.g) * t,
  b: a.b + (b.b - a.b) * t,
});

/** Composites a translucent colour onto the surface it sits on; Noli's roles are opaque. */
const over = (color: Rgba, base: Rgb): Rgb => (color.a >= 1 ? color : mix(base, color, color.a));

function hex(color: Rgb): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

function rgbOf(value: string): Rgb {
  return parseColor(value) ?? BLACK;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(channel: number): number {
  const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

function toOklch(color: Rgb): Oklch {
  const [r, g, b] = [toLinear(color.r), toLinear(color.g), toLinear(color.b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180) / Math.PI };
}

function linearOf({ L, C, h }: Oklch) {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const bb = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ] as const;
}

/** Lowers chroma until the colour fits in sRGB, keeping its lightness and hue. */
function inGamut(color: Oklch): Oklch {
  const fits = (C: number) =>
    linearOf({ ...color, C }).every((channel) => channel >= -0.0001 && channel <= 1.0001);
  if (fits(color.C)) return color;
  let low = 0;
  let high = color.C;
  for (let step = 0; step < 24; step += 1) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return { ...color, C: low };
}

function fromOklch(color: Oklch): Rgb {
  const [r, g, b] = linearOf(inGamut(color));
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

/** Moves only lightness until `base` reaches `minimum` contrast on every surface. */
function solveLightness(
  base: Oklch,
  against: readonly Rgb[],
  minimum: number,
  direction: "lighter" | "darker",
): Oklch {
  const contrastOf = (color: Oklch) =>
    Math.min(...against.map((surface) => contrast(fromOklch(color), surface)));
  if (contrastOf(base) >= minimum) return base;
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    const reaches = contrastOf({ ...base, L: mid }) >= minimum;
    if (reaches === (direction === "lighter")) high = mid;
    else low = mid;
  }
  return { ...base, L: direction === "lighter" ? high : low };
}

/** `color` with its hue kept and its lightness moved until it reads on `surface`. */
function readableColorOn(color: Rgb, surface: Rgb, minimum: number): Rgb {
  if (contrast(color, surface) >= minimum) return color;
  const direction = isDark(surface) ? "lighter" : "darker";
  return fromOklch(solveLightness(toOklch(color), [surface], minimum, direction));
}

function readableInk(fill: Rgb): Rgb {
  const light = contrast(fill, LIGHT_INK);
  const dark = contrast(fill, DARK_INK);
  if (Math.max(light, dark) >= 4.5) return light >= dark ? LIGHT_INK : DARK_INK;
  return contrast(fill, WHITE) >= contrast(fill, BLACK) ? WHITE : BLACK;
}

/** `foreground` softened toward `background` as far as `minimum` contrast allows. */
function softenedText(background: Rgb, foreground: Rgb, minimum: number): Rgb {
  let readable = foreground;
  let lower = 0;
  let upper = 1;
  for (let index = 0; index < 12; index += 1) {
    const amount = (lower + upper) / 2;
    const candidate = mix(foreground, background, amount);
    if (contrast(candidate, background) >= minimum) {
      readable = candidate;
      lower = amount;
    } else upper = amount;
  }
  return readable;
}

const mutedText = (background: Rgb, foreground: Rgb) =>
  softenedText(background, foreground, MUTED_CONTRAST[isDark(background) ? "dark" : "light"]);

/** A status colour's tinted surface and the ink that reads on it. */
function statusFamily(canvas: Rgb, color: Rgb, ink: Rgb) {
  const dark = isDark(canvas);
  const surface = mix(canvas, color, dark ? 0.16 : 0.08);
  const foreground = fromOklch(
    solveLightness(toOklch(ink), [surface], 4.6, dark ? "lighter" : "darker"),
  );
  return { color: hex(color), surface: hex(surface), foreground: hex(foreground) };
}

/** Every role from a canvas and an accent (the desktop's createVividThemeColors). */
function vividColors(canvasRgb: Rgb, accentRgb: Rgb): Record<ThemeColorRole, string> {
  const canvas = toOklch(canvasRgb);
  const accent = toOklch(accentRgb);
  const dark = isDark(canvasRgb);
  const hue = accent.C < 0.02 ? canvas.h : accent.h;
  const tintC = Math.min(0.045, Math.max(0.008, accent.C * 0.22));
  const step = dark ? 1 : -1;
  const surfaceAt = (deltaL: number, chroma = tintC): Oklch => ({
    L: Math.min(0.98, Math.max(0.05, canvas.L + step * deltaL)),
    C: chroma,
    h: hue,
  });
  const color = (value: Oklch) => hex(fromOklch(value));

  const textBase: Oklch = { L: dark ? 0.95 : 0.2, C: Math.min(0.035, accent.C * 0.25), h: hue };
  const text = fromOklch(solveLightness(textBase, [canvasRgb], 7, dark ? "lighter" : "darker"));
  const textMuted = mutedText(canvasRgb, text);
  const action: Oklch = {
    L: Math.min(0.85, Math.max(0.35, accent.L + (dark ? 0.06 : -0.02))),
    C: Math.max(accent.C * 0.9, 0.06),
    h: (hue + 50) % 360,
  };
  const actionRgb = fromOklch(action);
  const foregroundOn = (surface: Oklch) =>
    color(solveLightness(textBase, [fromOklch(surface)], 4.6, dark ? "lighter" : "darker"));

  const sidebar = surfaceAt(0.045, tintC * 1.4);
  const surfaceRaised = surfaceAt(0.05);
  const secondary = surfaceAt(dark ? 0.1 : 0.06, Math.min(0.09, accent.C * 0.5));
  const muted = surfaceAt(dark ? 0.06 : 0.04, Math.min(0.06, accent.C * 0.35));
  const accentSurface = surfaceAt(dark ? 0.13 : 0.08, Math.min(0.11, accent.C * 0.55));
  const messageSurface = surfaceAt(dark ? 0.16 : 0.1, Math.min(0.13, accent.C * 0.6));
  const updateSurface = surfaceAt(dark ? 0.14 : 0.09, Math.min(0.12, accent.C * 0.55));
  const searchMatch = fromOklch(surfaceAt(0.22, Math.min(0.12, accent.C)));
  const searchMatchActive = fromOklch(surfaceAt(0.4, Math.min(0.18, accent.C)));
  const standard = STANDARD_STATUS[dark ? "dark" : "light"];
  const error = statusFamily(canvasRgb, rgbOf(standard.error), rgbOf(standard.errorInk));
  const warning = statusFamily(canvasRgb, rgbOf(standard.warning), rgbOf(standard.warningInk));

  return {
    canvas: hex(canvasRgb),
    chrome: hex(canvasRgb),
    toolbar: hex(canvasRgb),
    toolbarForeground: hex(text),
    toolbarBorder: color(surfaceAt(dark ? 0.14 : 0.1, Math.min(0.08, accent.C * 0.4))),
    toolbarControl: color(surfaceAt(dark ? 0.09 : 0.05, tintC * 1.3)),
    toolbarControlForeground: hex(text),
    toolbarControlHover: color(surfaceAt(dark ? 0.14 : 0.09, tintC * 1.6)),
    surface: color(surfaceAt(0.015)),
    surfaceRaised: color(surfaceRaised),
    surfaceOverlay: color(surfaceAt(0.075)),
    text: hex(text),
    textMuted: hex(textMuted),
    border: color(surfaceAt(dark ? 0.16 : 0.12, Math.min(0.07, accent.C * 0.35))),
    input: color(surfaceAt(dark ? 0.21 : 0.16, Math.min(0.08, accent.C * 0.4))),
    focus: hex(accentRgb),
    accent: hex(accentRgb),
    accentForeground: hex(readableInk(accentRgb)),
    secondary: color(secondary),
    secondaryForeground: foregroundOn(secondary),
    muted: color(muted),
    mutedForeground: hex(softenedText(fromOklch(muted), text, 4.6)),
    placeholder: hex(softenedText(fromOklch(surfaceRaised), text, 4.6)),
    secondaryLabel: hex(textMuted),
    iconMuted: hex(textMuted),
    error: error.color,
    errorForeground: error.foreground,
    errorSurface: error.surface,
    warning: warning.color,
    warningForeground: warning.foreground,
    warningSurface: warning.surface,
    update: hex(accentRgb),
    updateForeground: foregroundOn(updateSurface),
    updateSurface: color(updateSurface),
    accentSurface: color(accentSurface),
    accentSurfaceForeground: foregroundOn(accentSurface),
    messageSurface: color(messageSurface),
    messageForeground: foregroundOn(messageSurface),
    messageAction: hex(actionRgb),
    messageActionForeground: hex(readableInk(actionRgb)),
    messageActionHover: color({ ...action, L: action.L + (dark ? 0.06 : -0.06) }),
    codeBackground: color(surfaceAt(0.035, tintC * 0.8)),
    codeForeground: hex(text),
    searchMatchBackground: hex(searchMatch),
    searchMatchForeground: hex(readableInk(searchMatch)),
    searchMatchActiveBackground: hex(searchMatchActive),
    searchMatchActiveForeground: hex(readableInk(searchMatchActive)),
    sidebar: color(sidebar),
    sidebarForeground: foregroundOn(sidebar),
    sidebarMutedForeground: hex(mutedText(fromOklch(sidebar), text)),
    sidebarControlSurface: color(surfaceAt(dark ? 0.1 : 0.07, tintC * 1.5)),
    sidebarRowHover: color(surfaceAt(dark ? 0.08 : 0.06, Math.min(0.08, accent.C * 0.45))),
    sidebarRowActive: color(surfaceAt(dark ? 0.12 : 0.09, Math.min(0.1, accent.C * 0.55))),
    sidebarRowSelected: color(surfaceAt(dark ? 0.14 : 0.1, Math.min(0.11, accent.C * 0.6))),
    sidebarBorder: color(surfaceAt(dark ? 0.17 : 0.12, Math.min(0.08, accent.C * 0.4))),
    terminalBackground: hex(canvasRgb),
    terminalForeground: hex(text),
    terminalCursor: hex(accentRgb),
    terminalSelection: color(surfaceAt(dark ? 0.18 : 0.12, Math.min(0.12, accent.C * 0.55))),
    terminalScrollbar: color(surfaceAt(dark ? 0.22 : 0.16, tintC)),
    terminalScrollbarHover: color(surfaceAt(dark ? 0.3 : 0.22, tintC)),
  };
}

export interface InstalledPalette {
  readonly colors: ThemeColors;
  readonly signal: ThemeSignal;
  /** xterm's 16 ANSI colours as the theme sets them, flattened onto its terminal; null if unset. */
  readonly ansi: readonly (string | null)[];
}

function mapVariant(variant: ThemeVariant): InstalledPalette {
  const raw = (key: string) => parseColor(variant.colors[key]);
  const solid = (base: Rgb, ...keys: string[]): Rgb | null => {
    for (const key of keys) {
      const color = raw(key);
      if (color) return over(color, base);
    }
    return null;
  };
  // Accents and status colours must be mostly opaque, as in 0.1's palette: a faint one is not
  // the theme's colour to build on.
  const strong = (base: Rgb, ...keys: string[]): Rgb | null => {
    for (const key of keys) {
      const color = raw(key);
      if (color && color.a >= 0.5) return over(color, base);
    }
    return null;
  };
  // A translucent editor sits on black, as in VS Code; the store guarantees one of the two.
  const canvas = solid(BLACK, "editor.background", "editorPane.background") ?? BLACK;
  const standard =
    variant.appearance === "dark" ? NOLI_CODE_DARK_THEME_COLORS : NOLI_CODE_LIGHT_THEME_COLORS;
  const raisedCandidate = solid(canvas, "editorWidget.background", "dropdown.background");
  const standsApart = (a: Rgb, b: Rgb) => contrast(a, b) >= 1.1;
  const apartFromSurfaces = (color: Rgb) =>
    standsApart(color, canvas) && (raisedCandidate === null || standsApart(color, raisedCandidate));

  // A transparent focusBorder ("#00000000") lands on the canvas and is the theme opting out.
  let accent =
    [
      "focusBorder",
      "button.background",
      "textLink.foreground",
      "activityBarBadge.background",
      "progressBar.background",
      "badge.background",
    ]
      .map((key) => strong(canvas, key))
      .find((color): color is Rgb => color !== null && apartFromSurfaces(color)) ?? null;
  accent ??=
    [rgbOf(standard.accent), WHITE, BLACK].find(apartFromSurfaces) ?? rgbOf(standard.accent);

  const derived = vividColors(canvas, mix(canvas, accent, 0.2));
  const sidebar =
    solid(canvas, "sideBar.background", "activityBar.background") ?? rgbOf(derived.sidebar);
  const terminal =
    solid(canvas, "terminal.background", "panel.background") ?? rgbOf(derived.terminalBackground);
  const readableOn = (surface: Rgb, fallback: string, ...keys: string[]): string => {
    const specified = solid(surface, ...keys);
    if (specified && contrast(specified, surface) >= 4.5) return hex(specified);
    if (contrast(rgbOf(fallback), surface) >= 4.5) return fallback;
    return hex(isDark(surface) ? WHITE : BLACK);
  };
  // Status colours also fill controls with white text, so a dim one keeps its hue and lightens.
  const status = (fallback: string, ...keys: string[]): Rgb => {
    const specified = strong(canvas, ...keys);
    const base = specified && standsApart(specified, canvas) ? specified : rgbOf(fallback);
    return readableColorOn(base, canvas, 4.5);
  };
  const surfaceRaised = raisedCandidate ?? rgbOf(derived.surfaceRaised);
  const textMuted = readableOn(
    canvas,
    derived.textMuted,
    "descriptionForeground",
    "disabledForeground",
  );
  // The action (the switch's on-track) stands apart from canvas, raised surface and the off-track's
  // muted ink, judged in rounded hex: the theme's button, its accent, the stock accent, then black or
  // white; failing all, the one (or a midtone) with the best of its worst contrasts.
  const button = strong(canvas, "button.background");
  const actionAgainst = [canvas, surfaceRaised, rgbOf(textMuted)].map((color) => rgbOf(hex(color)));
  const actionCandidates = [button, accent, rgbOf(standard.accent), WHITE, BLACK].filter(
    (color): color is Rgb => color !== null,
  );
  const worstContrast = (color: Rgb) =>
    Math.min(...actionAgainst.map((surface) => contrast(rgbOf(hex(color)), surface)));
  const action =
    actionCandidates.find((color) => worstContrast(color) >= 1.1) ??
    [...actionCandidates, rgbOf("#808080")].reduce((best, color) =>
      worstContrast(color) > worstContrast(best) ? color : best,
    );
  // Judged as shipped, as the borders are: the rounded hex, against the rounded canvas and action.
  const shipped = (color: Rgb) => rgbOf(hex(color));
  const inputApart = (color: Rgb) =>
    standsApart(shipped(color), shipped(canvas)) && standsApart(shipped(color), shipped(action));
  const input =
    ["input.background", "input.border"]
      .map((key) => solid(canvas, key))
      .find((color): color is Rgb => color !== null && inputApart(color)) ??
    [derived.input, derived.surfaceRaised, standard.input, "#000000", "#ffffff"]
      .map(rgbOf)
      .find(inputApart) ??
    rgbOf("#808080");
  const searchMatch =
    solid(canvas, "editor.findMatchHighlightBackground") ?? rgbOf(derived.searchMatchBackground);
  const searchMatchActive =
    solid(canvas, "editor.findMatchBackground") ?? rgbOf(derived.searchMatchActiveBackground);
  const text = readableOn(canvas, derived.text, "editor.foreground", "foreground");
  const error = status(derived.error, "editorError.foreground", "errorForeground");
  const warning = status(derived.warning, "editorWarning.foreground");
  const errorFamily = statusFamily(canvas, error, error);
  const warningFamily = statusFamily(canvas, warning, warning);
  const accentSurface =
    solid(canvas, "list.activeSelectionBackground", "list.hoverBackground") ??
    rgbOf(derived.accentSurface);
  const pick = (base: Rgb, fallback: string, ...keys: string[]) => {
    const color = solid(base, ...keys);
    return color ? hex(color) : fallback;
  };
  // A border must stand apart from all it edges (the canvas border edges cards too), or outlines
  // vanish: the theme's, then the derived one, then the base moved ever further toward white or
  // black, and failing all, the step that stands furthest apart.
  const pickApart = (base: Rgb, also: Rgb[], fallback: string, ...keys: string[]) => {
    // Judged as shipped: the rounded hex, against the rounded colours it edges.
    const edged = [base, ...also].map((color) => rgbOf(hex(color)));
    const worst = (candidate: Rgb) =>
      Math.min(...edged.map((color) => contrast(rgbOf(hex(candidate)), color)));
    const toward = isDark(base) ? WHITE : BLACK;
    const steps = [0.2, 0.35, 0.5, 0.7, 1].map((amount) => mix(base, toward, amount));
    const candidates = [...keys.map((key) => solid(base, key)), rgbOf(fallback), ...steps].filter(
      (candidate): candidate is Rgb => candidate !== null,
    );
    const color =
      candidates.find((candidate) => worst(candidate) >= 1.1) ??
      steps.reduce((best, candidate) => (worst(candidate) > worst(best) ? candidate : best));
    return hex(color);
  };
  const surface = pick(canvas, derived.surface, "editorWidget.background");

  const colors: ThemeColors = {
    ...derived,
    canvas: hex(canvas),
    text,
    toolbarForeground: text,
    toolbarControlForeground: text,
    codeForeground: text,
    textMuted,
    secondaryLabel: textMuted,
    iconMuted: textMuted,
    surface,
    surfaceRaised: hex(surfaceRaised),
    surfaceOverlay: pick(
      canvas,
      derived.surfaceOverlay,
      "menu.background",
      "quickInput.background",
      "dropdown.background",
    ),
    // It edges every card: the surface, grouped cards (muted) and raised ones.
    border: pickApart(
      canvas,
      [rgbOf(surface), rgbOf(derived.muted), surfaceRaised],
      derived.border,
      "panel.border",
      "editorGroup.border",
      "contrastBorder",
    ),
    input: hex(input),
    placeholder: readableOn(surfaceRaised, derived.placeholder, "input.placeholderForeground"),
    error: errorFamily.color,
    errorForeground: errorFamily.foreground,
    errorSurface: errorFamily.surface,
    warning: warningFamily.color,
    warningForeground: warningFamily.foreground,
    warningSurface: warningFamily.surface,
    accentSurface: hex(accentSurface),
    accentSurfaceForeground: readableOn(
      accentSurface,
      derived.accentSurfaceForeground,
      "list.activeSelectionForeground",
      "list.hoverForeground",
    ),
    codeBackground: pick(canvas, derived.codeBackground, "textCodeBlock.background"),
    searchMatchBackground: hex(searchMatch),
    searchMatchForeground: readableOn(
      searchMatch,
      derived.searchMatchForeground,
      "editor.findMatchHighlightForeground",
      "editor.foreground",
      "foreground",
    ),
    searchMatchActiveBackground: hex(searchMatchActive),
    searchMatchActiveForeground: readableOn(
      searchMatchActive,
      derived.searchMatchActiveForeground,
      "editor.findMatchForeground",
      "editor.foreground",
      "foreground",
    ),
    sidebar: hex(sidebar),
    sidebarForeground: readableOn(sidebar, derived.sidebarForeground, "sideBar.foreground"),
    sidebarBorder: pickApart(sidebar, [], derived.sidebarBorder, "sideBar.border"),
    sidebarRowHover: pick(sidebar, derived.sidebarRowHover, "list.hoverBackground"),
    sidebarRowActive: pick(
      sidebar,
      derived.sidebarRowActive,
      "list.inactiveSelectionBackground",
      "list.hoverBackground",
    ),
    sidebarRowSelected: pick(sidebar, derived.sidebarRowSelected, "list.activeSelectionBackground"),
    terminalBackground: hex(terminal),
    terminalForeground: readableOn(terminal, derived.terminalForeground, "terminal.foreground"),
    terminalCursor: pick(
      terminal,
      derived.terminalCursor,
      "terminalCursor.foreground",
      "editorCursor.foreground",
    ),
    terminalSelection: pick(
      terminal,
      derived.terminalSelection,
      "terminal.selectionBackground",
      "editor.selectionBackground",
    ),
    terminalScrollbar: pick(terminal, derived.terminalScrollbar, "scrollbarSlider.background"),
    terminalScrollbarHover: pick(
      terminal,
      derived.terminalScrollbarHover,
      "scrollbarSlider.hoverBackground",
    ),
    accent: hex(accent),
    focus: hex(accent),
    update: hex(accent),
    accentForeground: readableOn(accent, derived.accentForeground, "button.foreground"),
    messageAction: hex(action),
    messageActionForeground: readableOn(
      action,
      derived.messageActionForeground,
      "button.foreground",
    ),
  };
  // Status inks for done and notices; Noli lifts each to the contrast it needs.
  const ok = strong(canvas, "terminal.ansiGreen", "gitDecoration.addedResourceForeground");
  const info = strong(canvas, "terminal.ansiCyan", "editorInfo.foreground");
  return {
    colors,
    signal: { ...(ok ? { ok: hex(ok) } : {}), ...(info ? { info: hex(info) } : {}) },
    ansi: ANSI_KEYS.map((key) => {
      const color = solid(terminal, key);
      return color ? hex(color) : null;
    }),
  };
}

const palettes = new WeakMap<ThemeVariant, InstalledPalette>();

/** The roles, status inks and ANSI colours of an installed variant, worked out once per variant. */
export function installedPalette(variant: ThemeVariant): InstalledPalette {
  let palette = palettes.get(variant);
  if (!palette) {
    palette = mapVariant(variant);
    palettes.set(variant, palette);
  }
  return palette;
}
