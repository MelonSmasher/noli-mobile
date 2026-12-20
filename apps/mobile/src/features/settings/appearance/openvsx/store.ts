// Carried from 0.1's src/appearance/store.ts and src/ui/theme/record.ts (PORT-PLAN.md §9.2). The
// installed themes are one size-capped mobile preference, `themes`; which one is in use is the
// usual theme ids, with an installed variant named `openvsx:<extension id>/<variant label>`.
import type { InstalledThemeId, InstalledThemeLookup } from "../../../../lib/mobileTheme";
import type { Theme, ThemeVariant } from "./core";
import { MAX_THEMES, OPEN_LICENSES } from "./limits";
import { isRecord, parseColor, USED_COLOR_KEYS } from "./palette";
import { installedPalette } from "./theme-colors";

/** How many installed themes this device keeps. */
export const MAX_INSTALLED_THEMES = 32;
/**
 * The `themes` preference's cap in UTF-8 bytes, so loading preferences stays small; the
 * preference sanitiser drops a longer value. A Dracula variant saves in about 1.5 KiB.
 */
export const MAX_THEMES_BYTES = 256 * 1024;
const FORMAT = 1;

/** A validated, flattened theme: everything needed after a relaunch, no package kept. */
export type InstalledTheme = Theme;

export interface InstalledVariant extends ThemeVariant {
  readonly id: InstalledThemeId;
  readonly theme: InstalledTheme;
}

export interface InstalledThemes extends InstalledThemeLookup {
  readonly themes: readonly InstalledTheme[];
  readonly variants: ReadonlyMap<string, InstalledVariant>;
  /** Saved themes left out as invalid, repeated or over MAX_INSTALLED_THEMES. */
  readonly dropped: number;
}

function installedThemes(
  themes: readonly InstalledTheme[],
  variants: ReadonlyMap<string, InstalledVariant>,
  dropped: number,
): InstalledThemes {
  return {
    themes,
    variants,
    dropped,
    appearanceOf: (id) => variants.get(id)?.appearance ?? null,
    paletteOf: (id) => {
      const variant = variants.get(id);
      return variant ? installedPalette(variant) : null;
    },
  };
}

const NONE = installedThemes([], new Map(), 0);

export function installedVariantId(themeId: string, label: string): InstalledThemeId {
  return `openvsx:${themeId}/${label}`;
}

const EXTENSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const shortText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;

/** Only colours the app reads, each in a form VS Code accepts, around an editor surface. */
function validColors(value: unknown): value is Record<string, string> {
  if (!isRecord(value) || (!value["editor.background"] && !value["editorPane.background"])) {
    return false;
  }
  // A key this version doesn't read is ignored (a later list may be shorter), never fatal.
  return Object.entries(value).every(
    ([key, colour]) =>
      !USED_COLOR_KEYS.has(key) || (typeof colour === "string" && parseColor(colour) !== null),
  );
}

/** Whether a stored value is a usable theme; an invalid one is dropped on load. */
export function validTheme(value: unknown): value is InstalledTheme {
  if (!isRecord(value)) return false;
  const { id, name, publisher, version, license, variants } = value;
  if (
    typeof id !== "string" ||
    !EXTENSION_ID.test(id) ||
    !shortText(name, 256) ||
    !shortText(publisher, 256) ||
    !shortText(version, 256) ||
    typeof license !== "string" ||
    !OPEN_LICENSES.has(license) ||
    !Array.isArray(variants) ||
    variants.length === 0 ||
    variants.length > MAX_THEMES
  ) {
    return false;
  }
  const labels = new Set<string>();
  for (const variant of variants) {
    if (!isRecord(variant)) return false;
    const { label, appearance, colors } = variant;
    if (!shortText(label, 1536) || !label || labels.has(label)) return false;
    labels.add(label);
    if (appearance !== "light" && appearance !== "dark") return false;
    if (!validColors(colors)) return false;
  }
  return true;
}

/** Keeps only the stored fields, so nothing else rides along into the preference. */
export function installedThemeOf(theme: Theme): InstalledTheme {
  return {
    id: theme.id,
    name: theme.name,
    publisher: theme.publisher,
    version: theme.version,
    license: theme.license,
    variants: theme.variants.map(({ label, appearance, colors }) => ({
      label,
      appearance,
      colors,
    })),
  };
}

export function serializeInstalledThemes(themes: readonly InstalledTheme[]): string {
  return JSON.stringify({ format: FORMAT, themes: themes.map(installedThemeOf) });
}

/**
 * Reads the `themes` preference. Every theme is validated: an invalid or repeated one is dropped,
 * as is any past MAX_INSTALLED_THEMES. Unreadable text is no themes.
 */
export function parseInstalledThemes(text: string | undefined): InstalledThemes {
  if (!text) return NONE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return installedThemes([], new Map(), 1);
  }
  if (!isRecord(parsed) || parsed.format !== FORMAT || !Array.isArray(parsed.themes)) {
    return installedThemes([], new Map(), 1);
  }
  const themes: InstalledTheme[] = [];
  const variants = new Map<string, InstalledVariant>();
  const ids = new Set<string>();
  let dropped = 0;
  for (const value of parsed.themes) {
    if (
      !validTheme(value) ||
      ids.has(value.id.toLowerCase()) ||
      themes.length === MAX_INSTALLED_THEMES
    ) {
      dropped += 1;
      continue;
    }
    ids.add(value.id.toLowerCase());
    themes.push(value);
    for (const variant of value.variants) {
      const id = installedVariantId(value.id, variant.label);
      variants.set(id, { ...variant, id, theme: value });
    }
  }
  return installedThemes(themes, variants, dropped);
}

let lastRead: { readonly text: string | undefined; readonly themes: InstalledThemes } | null = null;

/** `parseInstalledThemes`, remembered for the last text, so each render does not parse again. */
export function readInstalledThemes(text: string | undefined): InstalledThemes {
  if (lastRead !== null && lastRead.text === text) return lastRead.themes;
  const themes = parseInstalledThemes(text);
  lastRead = { text, themes };
  return themes;
}

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;

export type CapacityProblem = "too-many" | "too-large";

/**
 * Why `themes` cannot be kept: more than MAX_INSTALLED_THEMES, or saved text over
 * MAX_THEMES_BYTES, which loading would refuse. Null when it fits.
 */
export function capacityProblem(themes: readonly InstalledTheme[]): CapacityProblem | null {
  if (themes.length > MAX_INSTALLED_THEMES) return "too-many";
  if (utf8Bytes(serializeInstalledThemes(themes)) > MAX_THEMES_BYTES) return "too-large";
  return null;
}

/** `themes` with `theme` added, or in place of the installed one with its id (an update). */
export function withTheme(
  themes: readonly InstalledTheme[],
  theme: InstalledTheme,
): InstalledTheme[] {
  const at = themes.findIndex((t) => t.id.toLowerCase() === theme.id.toLowerCase());
  return at === -1 ? [...themes, theme] : themes.map((t, index) => (index === at ? theme : t));
}

export function withoutTheme(themes: readonly InstalledTheme[], id: string): InstalledTheme[] {
  return themes.filter((theme) => theme.id !== id);
}
