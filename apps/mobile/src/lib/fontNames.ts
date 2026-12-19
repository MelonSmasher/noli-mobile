/**
 * The bundled faces' names: each weight is its own family on iOS, where a face is found by its
 * PostScript name, and app.config.ts registers the same names on Android.
 */
export const INTER_FONT_FAMILIES = {
  regular: "Inter-Regular",
  medium: "Inter-Medium",
  semibold: "Inter-SemiBold",
  bold: "Inter-Bold",
} as const;

/** JetBrains Mono for chrome (labels, buttons, badges, paths, counters, status). */
export const CHROME_FONT_FAMILIES = {
  regular: "JetBrainsMono-Regular",
  medium: "JetBrainsMono-Medium",
  bold: "JetBrainsMono-Bold",
} as const;
