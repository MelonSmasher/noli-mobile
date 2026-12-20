// Copied from the `themes` subpath of @melonsmasher/noli-presentation 0.1.0 (palette.js and
// type-guard.js; PORT-PLAN.md §9.2), typed. The colours kept now include those the desktop's
// VS Code import reads (noli:apps/web/src/vscodeThemeImport.ts); theme-colors.ts maps them.
export type Appearance = "light" | "dark";

/** Shared object guard for JSON boundaries. Fields still require checks. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Terminal renderer colours (xterm `ITheme` names) and the theme keys they come from. */
export const TERMINAL_KEYS = {
  background: "terminal.background",
  foreground: "terminal.foreground",
  cursor: "terminalCursor.foreground",
  cursorAccent: "terminalCursor.background",
  selectionBackground: "terminal.selectionBackground",
  black: "terminal.ansiBlack",
  red: "terminal.ansiRed",
  green: "terminal.ansiGreen",
  yellow: "terminal.ansiYellow",
  blue: "terminal.ansiBlue",
  magenta: "terminal.ansiMagenta",
  cyan: "terminal.ansiCyan",
  white: "terminal.ansiWhite",
  brightBlack: "terminal.ansiBrightBlack",
  brightRed: "terminal.ansiBrightRed",
  brightGreen: "terminal.ansiBrightGreen",
  brightYellow: "terminal.ansiBrightYellow",
  brightBlue: "terminal.ansiBrightBlue",
  brightMagenta: "terminal.ansiBrightMagenta",
  brightCyan: "terminal.ansiBrightCyan",
  brightWhite: "terminal.ansiBrightWhite",
} as const;

/** The 16 ANSI colours in xterm palette order. */
export const ANSI_KEYS = [
  TERMINAL_KEYS.black,
  TERMINAL_KEYS.red,
  TERMINAL_KEYS.green,
  TERMINAL_KEYS.yellow,
  TERMINAL_KEYS.blue,
  TERMINAL_KEYS.magenta,
  TERMINAL_KEYS.cyan,
  TERMINAL_KEYS.white,
  TERMINAL_KEYS.brightBlack,
  TERMINAL_KEYS.brightRed,
  TERMINAL_KEYS.brightGreen,
  TERMINAL_KEYS.brightYellow,
  TERMINAL_KEYS.brightBlue,
  TERMINAL_KEYS.brightMagenta,
  TERMINAL_KEYS.brightCyan,
  TERMINAL_KEYS.brightWhite,
] as const;

/** The 19 workbench colours the 0.1 palette read. */
const PALETTE_KEYS = [
  "editor.background",
  "editorPane.background",
  "editor.foreground",
  "foreground",
  "sideBar.background",
  "panel.background",
  "activityBar.background",
  "focusBorder",
  "button.background",
  "button.foreground",
  "textLink.foreground",
  "badge.background",
  "progressBar.background",
  "editorError.foreground",
  "errorForeground",
  "editorWarning.foreground",
  "editorInfo.foreground",
  "gitDecoration.addedResourceForeground",
  "gitDecoration.deletedResourceForeground",
] as const;

/** The further workbench colours the desktop's import maps onto Noli's roles. */
const DESKTOP_KEYS = [
  "editorWidget.background",
  "dropdown.background",
  "activityBarBadge.background",
  "descriptionForeground",
  "disabledForeground",
  "menu.background",
  "quickInput.background",
  "panel.border",
  "editorGroup.border",
  "contrastBorder",
  "input.background",
  "input.border",
  "input.placeholderForeground",
  "list.activeSelectionBackground",
  "list.activeSelectionForeground",
  "list.hoverForeground",
  "list.hoverBackground",
  "list.inactiveSelectionBackground",
  "textCodeBlock.background",
  "editor.findMatchHighlightBackground",
  "editor.findMatchBackground",
  "editor.findMatchHighlightForeground",
  "editor.findMatchForeground",
  "sideBar.foreground",
  "sideBar.border",
  "editorCursor.foreground",
  "editor.selectionBackground",
  "scrollbarSlider.background",
  "scrollbarSlider.hoverBackground",
] as const;

/** Every colour a stored variant may keep; everything else in a theme file is dropped. */
export const USED_COLOR_KEYS: ReadonlySet<string> = new Set<string>([
  ...PALETTE_KEYS,
  ...DESKTOP_KEYS,
  ...Object.values(TERMINAL_KEYS),
]);

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** VS Code accepts #RGB, #RGBA, #RRGGBB and #RRGGBBAA. */
export function parseColor(value: string | undefined): Rgba | null {
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value?.trim() ?? "")?.[1];
  if (!hex) return null;
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
  const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) / 255 : 1 };
}

/** Keeps only the colours the app reads, each in a form VS Code accepts. */
export function pickColors(colors: unknown): Record<string, string> {
  const picked: Record<string, string> = {};
  if (!isRecord(colors)) return picked;
  for (const [key, value] of Object.entries(colors)) {
    if (USED_COLOR_KEYS.has(key) && typeof value === "string" && parseColor(value)) {
      picked[key] = value.trim();
    }
  }
  return picked;
}

/** WCAG relative luminance of an sRGB colour. */
export function luminance(color: { readonly r: number; readonly g: number; readonly b: number }) {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** Whether a colour is dark, the one threshold the appearance and the palette's derivation share. */
export function isDark(color: { readonly r: number; readonly g: number; readonly b: number }) {
  return luminance(color) < 0.179;
}

/**
 * Dark or light, judged from the canvas Noli draws: the editor surface over black, as
 * theme-colors.ts composites a translucent one. The status and navigation bars follow this, so a
 * theme that declares the wrong `uiTheme` still gets bars that read. The install refuses a theme
 * with no editor surface, so `uiTheme` decides only for a variant saved some other way.
 */
export function appearanceOf(
  colors: Readonly<Record<string, string>>,
  declared: unknown,
): Appearance {
  const bg = parseColor(colors["editor.background"] ?? colors["editorPane.background"]);
  if (bg) {
    const canvas = { r: bg.r * bg.a, g: bg.g * bg.a, b: bg.b * bg.a };
    return isDark(canvas) ? "dark" : "light";
  }
  return declared === "vs" || declared === "light" || declared === "hc-light" ? "light" : "dark";
}
