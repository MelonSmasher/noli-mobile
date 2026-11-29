import { paletteFor } from "@melonsmasher/noli-presentation/themes";
import { paletteColor } from "@melonsmasher/noli-presentation/xterm";

import { ANSI_NAMES, type ThemeRecordVariant } from "./record";

/** What the terminal renderer draws with. */
export interface TerminalPalette {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly cursorAccent: string;
  readonly selection: string;
  /** xterm palette indexes 0–15. */
  readonly ansi: readonly string[];
}

/**
 * The terminal's colours from the variant `terminalVariantFor` chose (always
 * dark). Desktop gives xterm only --bg, --text (text and cursor) and --border;
 * mobile also uses each terminal colour the theme sets, and xterm's default for
 * an ANSI index it leaves out.
 */
export function terminalPaletteFor(variant: ThemeRecordVariant): TerminalPalette {
  const palette = paletteFor(variant);
  const { terminal } = variant;
  const bg = palette["--bg"]!;
  const text = palette["--text"]!;
  return {
    background: terminal.background ?? bg,
    foreground: terminal.foreground ?? text,
    cursor: terminal.cursor ?? text,
    cursorAccent: terminal.cursorAccent ?? bg,
    selection: terminal.selectionBackground ?? palette["--border"]!,
    ansi: ANSI_NAMES.map((_, index) => paletteColor(index, terminal)),
  };
}
