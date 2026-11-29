import {
  isRecord,
  terminalColorsFor,
  type TerminalColors,
  type Theme,
  type ThemeVariant,
} from "@melonsmasher/noli-presentation/themes";

/**
 * The workbench colours `paletteFor` reads (noli palette.ts). A stored variant
 * keeps only these; its terminal colours live in `terminal`.
 */
export const PALETTE_KEYS = [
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
  "terminal.ansiGreen",
  "terminal.ansiYellow",
  "terminal.ansiRed",
  "terminal.ansiBlue",
  "terminal.ansiMagenta",
  "gitDecoration.addedResourceForeground",
  "gitDecoration.deletedResourceForeground",
] as const;

/** The 16 ANSI colours in xterm palette order. */
export const ANSI_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const satisfies readonly (keyof TerminalColors)[];

/** Every `TerminalColors` name `terminalColorsFor` can return. */
export const TERMINAL_NAMES = [
  "background",
  "foreground",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  ...ANSI_NAMES,
] as const satisfies readonly (keyof TerminalColors)[];

/** The most variants one extension may contribute (the Open VSX core's cap). */
const MAX_VARIANTS = 40;

/** A variant as the app stores it: the palette inputs plus its terminal colours. */
export interface ThemeRecordVariant extends ThemeVariant {
  /** From `terminalColorsFor` at install time; a key the theme leaves out stays undefined. */
  readonly terminal: TerminalColors;
}

/**
 * A validated, flattened theme. Everything the app needs after a relaunch is
 * here: no package file is kept.
 */
export interface ThemeRecord extends Theme {
  readonly variants: ThemeRecordVariant[];
}

/** Membership tables for validation. */
const PALETTE_KEY: Readonly<Record<string, true>> = Object.fromEntries(
  PALETTE_KEYS.map((key) => [key, true]),
);
const TERMINAL_NAME: Readonly<Record<string, true>> = Object.fromEntries(
  TERMINAL_NAMES.map((name) => [name, true]),
);

/** The colour forms VS Code and the theme core accept (palette.ts `parseColor`). */
const VS_CODE_COLOUR = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;

/** Flattens a theme from the Open VSX core (or the bundled one) into a record. */
export function toRecord(theme: Theme): ThemeRecord {
  return {
    id: theme.id,
    name: theme.name,
    publisher: theme.publisher,
    version: theme.version,
    variants: theme.variants.map((variant) => ({
      label: variant.label,
      appearance: variant.appearance,
      colors: Object.fromEntries(
        Object.entries(variant.colors).filter(([key]) => PALETTE_KEY[key]),
      ),
      terminal: terminalColorsFor(variant),
    })),
  };
}

/** Only known keys, each a colour the core would have kept. */
function validColors(value: unknown, known: Readonly<Record<string, true>>): boolean {
  return (
    isRecord(value) &&
    Object.entries(value).every(
      ([key, colour]) =>
        known[key] === true && typeof colour === "string" && VS_CODE_COLOUR.test(colour.trim()),
    )
  );
}

/**
 * Whether a stored value is a usable theme record (desktop `validTheme`, plus
 * the record's own shape). Invalid records are dropped on load.
 */
export function validRecord(value: unknown): value is ThemeRecord {
  if (!isRecord(value)) return false;
  const { id, name, publisher, version, variants } = value;
  if (
    typeof id !== "string" ||
    !id ||
    typeof name !== "string" ||
    typeof publisher !== "string" ||
    typeof version !== "string" ||
    !Array.isArray(variants) ||
    variants.length === 0 ||
    variants.length > MAX_VARIANTS
  ) {
    return false;
  }
  const labels = new Set<string>();
  for (const variant of variants) {
    if (!isRecord(variant)) return false;
    const { label, appearance, colors, terminal } = variant;
    if (typeof label !== "string" || labels.has(label)) return false;
    labels.add(label);
    if (appearance !== "light" && appearance !== "dark") return false;
    if (!validColors(colors, PALETTE_KEY) || !validColors(terminal, TERMINAL_NAME)) return false;
    // paletteFor needs an editor surface, as readVariants requires at install.
    const surface = colors as Record<string, string>;
    if (!surface["editor.background"] && !surface["editorPane.background"]) return false;
  }
  return true;
}
