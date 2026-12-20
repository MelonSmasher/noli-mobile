/** The Maestro release the flows are written for; CI installs this one. */
export const MAESTRO_VERSION = "2.14.0";

export interface Pass {
  readonly name: string;
  /** NOLI_LANG: the language the app is set to (strings.mts). */
  readonly language: "en" | "de";
  /** Only the flows with one of these tags (comma-separated); every flow when unset. */
  readonly tags?: string;
  /** Android's text size (font_scale) for the pass. */
  readonly fontScale: number;
  /** Whether the pass checks the share draft too (Android, where the runner can share in). */
  readonly share: boolean;
}

/**
 * English runs every flow. German runs what has text a translation changes, the first run among
 * them (subflows/welcome.yaml chooses the language, then relaunches to Welcome). Large text is
 * Android's largest size, over the flows where text wraps or squeezes.
 */
export const PASSES: readonly Pass[] = [
  { name: "en", language: "en", fontScale: 1, share: true },
  { name: "de", language: "de", tags: "i18n", fontScale: 1, share: true },
  { name: "large-text", language: "en", tags: "large-text", fontScale: 2, share: false },
];
