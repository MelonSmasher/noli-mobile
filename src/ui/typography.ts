import type { TextStyle } from "react-native";

import { MONO_FONT_FAMILY } from "../fonts";

export interface TypeRole {
  readonly fontSize: number;
  readonly lineHeight: number;
  /**
   * Largest Dynamic Type (iOS) / font scale (Android) multiplier this role
   * follows. React Native scales fontSize and lineHeight together up to it.
   */
  readonly maxScale: number;
}

/**
 * The mobile type scale (system UI font). Sizes and line heights follow
 * T3 Code `src/lib/typography.ts` (MIT); desktop's 11/12/13/15 is not used.
 *
 * Caps: body copy follows the user's setting furthest (2x reaches iOS AX3 /
 * Android 200 %); dense meta roles stop earlier so rows keep their structure;
 * titles cap lowest because they are already large and must stay on one or
 * two lines in a portrait phone header.
 */
export const TYPE_SCALE = {
  micro: { fontSize: 11, lineHeight: 14, maxScale: 1.6 },
  caption: { fontSize: 12, lineHeight: 16, maxScale: 1.8 },
  label: { fontSize: 13, lineHeight: 17, maxScale: 1.8 },
  footnote: { fontSize: 14, lineHeight: 19, maxScale: 2 },
  body: { fontSize: 16, lineHeight: 23, maxScale: 2 },
  headline: { fontSize: 18, lineHeight: 23, maxScale: 1.8 },
  title: { fontSize: 21, lineHeight: 28, maxScale: 1.6 },
  largeTitle: { fontSize: 26, lineHeight: 32, maxScale: 1.4 },
  display: { fontSize: 30, lineHeight: 36, maxScale: 1.3 },
} as const satisfies Record<string, TypeRole>;

export type TypeRoleName = keyof typeof TYPE_SCALE;

/** Native header titles: 18 heavy (T3 `Stack.tsx:162-172`), capped like headline. */
export const HEADER_TITLE = {
  fontSize: 18,
  fontWeight: "800",
  maxScale: TYPE_SCALE.headline.maxScale,
} as const;

/** Mono meta lines (branch · machine, paths, hashes): JetBrains Mono NF. */
export const MONO = { fontFamily: MONO_FONT_FAMILY, maxScale: 1.6 } as const;

/** Dense code surfaces: fixed rows with a line-number gutter. */
export const CODE_SURFACE = {
  rowHeight: 22,
  gutterWidth: 46,
  fontSize: TYPE_SCALE.caption.fontSize,
  lineNumberFontSize: TYPE_SCALE.micro.fontSize,
} as const;

export const FONT_WEIGHT = {
  regular: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
  heavy: "800",
} as const satisfies Record<string, TextStyle["fontWeight"]>;
