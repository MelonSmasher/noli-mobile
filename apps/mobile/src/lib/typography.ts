export const MOBILE_TYPOGRAPHY = {
  micro: { fontSize: 11, lineHeight: 14 },
  caption: { fontSize: 12, lineHeight: 16 },
  label: { fontSize: 13, lineHeight: 17 },
  footnote: { fontSize: 14, lineHeight: 19 },
  body: { fontSize: 16, lineHeight: 23 },
  headline: { fontSize: 18, lineHeight: 23 },
  title: { fontSize: 21, lineHeight: 28 },
  largeTitle: { fontSize: 26, lineHeight: 32 },
  display: { fontSize: 30, lineHeight: 36 },
} as const;

/** Chrome text never renders below this, whatever the text size preference (Noli's design language). */
export const CHROME_TEXT_MIN_SIZE = 10;

/** The smallest chrome size to ask for, so it still renders at 10 once the OS scales text down. */
export function chromeTextFloor(fontScale: number): number {
  return Math.ceil(CHROME_TEXT_MIN_SIZE / (fontScale > 0 && fontScale < 1 ? fontScale : 1));
}

export const MOBILE_CODE_SURFACE = {
  rowHeight: 22,
  gutterWidth: 46,
  codePadding: 7,
  textVerticalInset: 2,
  fontSize: MOBILE_TYPOGRAPHY.caption.fontSize,
  lineNumberFontSize: MOBILE_TYPOGRAPHY.micro.fontSize,
} as const;

/** Class names share the same scaled CSS variables as native text roles. */
export const MOBILE_TEXT_CLASSES = {
  micro: "text-3xs",
  caption: "text-2xs",
  label: "text-xs",
  footnote: "text-sm",
  body: "text-base",
  headline: "text-lg",
  title: "text-xl",
  largeTitle: "text-2xl",
  display: "text-3xl",
} as const satisfies Record<keyof typeof MOBILE_TYPOGRAPHY, string>;

// Code and chrome are monospace identifiers, which a hyphen would misread, so they're never
// hyphenated. Font family classes (global.css): mono and chrome are monospace; sans, medium, bold
// and the noli- weights are Inter. On Android an `android:` one wins over a plain one, then the
// last one; an `ios:` one never applies.
const FONT_CLASS =
  /(?:^|\s)(android:)?font-(mono|chrome(?:-medium|-bold)?|sans|medium|bold|noli-[a-z]+)(?=\s|$)/g;
// Chrome's JetBrains Mono, the system "monospace", and the code font a user picks (Meslo).
const MONOSPACE_FAMILY = /mono|^MesloLGS/i;

/**
 * Whether Android may hyphenate a text: prose and labels do, code and chrome (identifiers) never.
 * A `fontFamily` set through `style` decides over the classes, as it draws over them.
 */
export function androidHyphenation(
  className: string | undefined,
  fontFamily?: string,
): "none" | "normal" {
  if (fontFamily !== undefined) return MONOSPACE_FAMILY.test(fontFamily) ? "none" : "normal";
  if (className === undefined || !className.includes("font-")) return "normal";
  let plain: string | undefined;
  let android: string | undefined;
  FONT_CLASS.lastIndex = 0;
  for (let match = FONT_CLASS.exec(className); match; match = FONT_CLASS.exec(className)) {
    if (match[1]) android = match[2];
    else plain = match[2];
  }
  const family = android ?? plain;
  return family === "mono" || family?.startsWith("chrome") ? "none" : "normal";
}

/** The `fontFamily` a style sets, the last one winning as React Native flattens it. */
export function styleFontFamily(style: unknown): string | undefined {
  return lastFontFamily(style) ?? undefined;
}

// Null when a style sets `fontFamily: undefined`, which clears an earlier one as flattening does;
// undefined when it doesn't set one at all.
function lastFontFamily(style: unknown): string | null | undefined {
  if (Array.isArray(style)) {
    for (let index = style.length - 1; index >= 0; index -= 1) {
      const family = lastFontFamily(style[index]);
      if (family !== undefined) return family;
    }
    return undefined;
  }
  if (typeof style !== "object" || style === null || !("fontFamily" in style)) return undefined;
  return typeof style.fontFamily === "string" ? style.fontFamily : null;
}
