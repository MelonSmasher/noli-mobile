import { EVERGRUV_ID, isRecord, type Appearance } from "@melonsmasher/noli-presentation/themes";

import { BUNDLED_THEME, validRecord, type ThemeRecord } from "../ui/theme";

/** Desktop's style modes: follow the OS, follow daylight, or one appearance. */
export type Mode = "system" | "day-night" | Appearance;

export const MODES: readonly Mode[] = ["system", "day-night", "light", "dark"];

/** The theme in use and its light and dark slots (desktop `Choice`). */
export interface Choice {
  readonly theme: string;
  readonly mode: Mode;
  /** Variant label each appearance uses; null is that appearance's first. */
  readonly light: string | null;
  readonly dark: string | null;
}

export const DEFAULT_CHOICE: Choice = {
  theme: EVERGRUV_ID,
  mode: "system",
  light: null,
  dark: null,
};

/** What is saved on this device: the choice and every installed theme's record. */
export interface StoredAppearance {
  readonly choice: Choice;
  /** Installed from Open VSX; never Evergruv, which the app re-reads on launch. */
  readonly installed: readonly ThemeRecord[];
}

/** A saved appearance as read at launch. */
export interface LoadedAppearance extends StoredAppearance {
  /** Why saved themes were not loaded, shown in Settings → Appearance; null when all were. */
  readonly notice: string | null;
}

/** How many installed themes this device keeps. */
export const MAX_INSTALLED_THEMES = 32;
/**
 * The saved file's cap in UTF-8 bytes, so launch's synchronous read, parse
 * and validation stay small. A saved style is about 1.1 KiB (Dracula: 2.3 KiB
 * for two) and the core allows 40 per theme, so the largest theme fits ~11 times.
 */
export const MAX_SAVED_BYTES = 512 * 1024;

/** The saved file was over MAX_SAVED_BYTES and was not read. */
export class SavedAppearanceTooLarge extends Error {
  constructor(readonly bytes: number) {
    super(`Saved appearance is ${bytes} bytes, over ${MAX_SAVED_BYTES}.`);
    this.name = "SavedAppearanceTooLarge";
  }
}

const TOO_LARGE_NOTICE = `Saved themes were over the ${MAX_SAVED_BYTES / 1024} KB storage limit and were not loaded; Evergruv is in use.`;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/** One small text file in app storage (non-secret). */
export interface TextFile {
  /** The file's text, or null when it does not exist. */
  read(): string | null;
  /** Replaces the file's text. */
  write(text: string): void;
}

const FORMAT = 1;

export function serializeAppearance(appearance: StoredAppearance): string {
  return JSON.stringify({
    format: FORMAT,
    choice: appearance.choice,
    installed: appearance.installed,
  });
}

/** The label among `variants` that saves longest, or null when null saves longer. */
function longestLabel(variants: readonly { readonly label: string }[]): string | null {
  let longest: string | null = null;
  let bytes = utf8Bytes(JSON.stringify(null));
  for (const { label } of variants) {
    const size = utf8Bytes(JSON.stringify(label));
    if (size > bytes) {
      longest = label;
      bytes = size;
    }
  }
  return longest;
}

/**
 * The most bytes the saved file can take with `installed`, whatever is chosen
 * among them and Evergruv: the longest theme id with the longest mode and the
 * longest light and dark variant labels it offers.
 */
export function maxSavedBytes(installed: readonly ThemeRecord[]): number {
  let max = 0;
  for (const theme of [BUNDLED_THEME, ...installed]) {
    const choice: Choice = {
      theme: theme.id,
      mode: "day-night",
      light: longestLabel(theme.variants.filter((v) => v.appearance === "light")),
      dark: longestLabel(theme.variants.filter((v) => v.appearance === "dark")),
    };
    max = Math.max(max, utf8Bytes(serializeAppearance({ choice, installed })));
  }
  return max;
}

/**
 * Why `installed` cannot be kept — over MAX_INSTALLED_THEMES themes, or a
 * saved file that some theme, mode and style choice would take over
 * MAX_SAVED_BYTES — naming the theme being added; null when it fits. The
 * headroom means no later choice can push the saved file over the cap.
 */
export function capacityError(installed: readonly ThemeRecord[], adding: string): string | null {
  if (installed.length > MAX_INSTALLED_THEMES) {
    return `Theme storage is full (${MAX_INSTALLED_THEMES} themes). Remove a theme to install ${adding}.`;
  }
  if (maxSavedBytes(installed) > MAX_SAVED_BYTES) {
    return `Theme storage is full (${MAX_SAVED_BYTES / 1024} KB). Remove a theme to install ${adding}.`;
  }
  return null;
}

function parseChoice(value: unknown): Choice | null {
  if (!isRecord(value) || typeof value.theme !== "string") return null;
  const mode = MODES.find((m) => m === value.mode);
  if (!mode) return null;
  return {
    theme: value.theme,
    mode,
    light: typeof value.light === "string" ? value.light : null,
    dark: typeof value.dark === "string" ? value.dark : null,
  };
}

/**
 * Reads the saved appearance. A file over MAX_SAVED_BYTES is not parsed, and
 * at most MAX_INSTALLED_THEMES records are kept; either way `notice` says so.
 * Every record is validated: an invalid one is dropped, and a choice naming a
 * dropped theme falls back to Evergruv when it is resolved. An unreadable
 * file is the defaults.
 */
export function loadAppearance(file: TextFile): LoadedAppearance {
  const defaults = (notice: string | null = null): LoadedAppearance => ({
    choice: DEFAULT_CHOICE,
    installed: [],
    notice,
  });
  let parsed: unknown;
  try {
    const text = file.read();
    if (text === null) return defaults();
    // UTF-16 length never exceeds UTF-8 bytes, so the cheap check goes first.
    if (text.length > MAX_SAVED_BYTES || utf8Bytes(text) > MAX_SAVED_BYTES) {
      return defaults(TOO_LARGE_NOTICE);
    }
    parsed = JSON.parse(text);
  } catch (cause) {
    if (cause instanceof SavedAppearanceTooLarge) return defaults(TOO_LARGE_NOTICE);
    console.warn("Saved appearance is unreadable; using Evergruv.", cause);
    return defaults();
  }
  if (!isRecord(parsed) || parsed.format !== FORMAT) return defaults();
  const stored = Array.isArray(parsed.installed) ? parsed.installed : [];
  const installed: ThemeRecord[] = [];
  let over = 0;
  for (const record of stored) {
    if (!validRecord(record)) {
      console.warn("Dropped an invalid saved theme record.");
      continue;
    }
    if (record.id === EVERGRUV_ID || installed.some((t) => t.id === record.id)) continue;
    if (installed.length === MAX_INSTALLED_THEMES) over += 1;
    else installed.push(record);
  }
  return {
    choice: parseChoice(parsed.choice) ?? DEFAULT_CHOICE,
    installed,
    notice:
      over === 0
        ? null
        : `${over} saved ${over === 1 ? "theme was" : "themes were"} over the limit of ${MAX_INSTALLED_THEMES} and not loaded.`,
  };
}

/**
 * The text to save for `appearance`, or null when it is over MAX_SAVED_BYTES:
 * launch would refuse such a file, so it is never written and the last saved
 * file stays.
 */
export function savedText(appearance: StoredAppearance): string | null {
  const text = serializeAppearance(appearance);
  return utf8Bytes(text) > MAX_SAVED_BYTES ? null : text;
}
