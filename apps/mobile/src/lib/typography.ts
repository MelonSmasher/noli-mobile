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

// Code and chrome (paths, branches, commands, counts) are monospace identifiers: a hyphen Android
// adds inside one reads as part of the name, so they keep Android's default of no hyphenation.
const IDENTIFIER_FONT = /(?:^|\s)(?:android:)?font-(?:mono|chrome(?:-medium|-bold)?)(?:\s|$)/;

/** Whether Android may hyphenate a text: prose and labels do, code and chrome (identifiers) never. */
export function androidHyphenation(className: string | undefined): "none" | "normal" {
  return className !== undefined && IDENTIFIER_FONT.test(className) ? "none" : "normal";
}
