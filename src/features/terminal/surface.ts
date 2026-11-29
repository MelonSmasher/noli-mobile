import type { Overlay } from "@melonsmasher/noli-presentation/terminal";

import { StateFlag } from "../../../modules/noli-terminal/src/state";
import type { TerminalPalette } from "../../ui/theme";

/**
 * The renderer as the terminal's logic sees it (`TerminalSurface`):
 * platform-neutral, so transport, sequencing and
 * prediction never depend on how the screen is drawn. The app's surface is
 * the native libghostty-vt terminal (`NativeSurface`); tests use a headless
 * xterm behind the same interface.
 */
export interface TerminalSurface {
  /** Parses output synchronously; returns the terminal's answers to queries in it. */
  feed(data: string): string;
  /** Full reset before replaying a `reset` item. */
  reset(): void;
  /** `[cols, rows, cursorX, cursorLine, screenTop, viewportTop, flags, generation]` (`StateFlag` bits). */
  state(): readonly number[];
  /** `[chars, meta]` with `meta` `[width, fg, bg, flags]` per cell, or `null` outside the buffer. */
  row(line: number): [string[], number[]] | null;
  /** Draws the predictor's overlay over the terminal. */
  setOverlay(overlay: Overlay): void;
  setTheme(palette: TerminalPalette): void;
  selectionText(): string | null;
  clearSelection(): void;
  scrollToBottom(): void;
  /** The visible rows as plain text. */
  visibleText(): string;
  dispose(): void;
}

export { StateFlag };

/** Index of each value in `TerminalSurface.state()`. */
export const STATE = {
  cols: 0,
  rows: 1,
  cursorX: 2,
  cursorLine: 3,
  screenTop: 4,
  viewportTop: 5,
  flags: 6,
  generation: 7,
} as const;

function rgb(colour: string): number {
  const hex = /^#([0-9a-f]{6})$/i.exec(colour)?.[1];
  if (!hex) throw new TypeError(`Terminal colour ${colour} is not #RRGGBB.`);
  return Number.parseInt(hex, 16);
}

/** `setTheme`'s colour list: foreground, background, cursor, cursor accent, selection, ANSI 0-15. */
export function themeColors(palette: TerminalPalette): number[] {
  return [
    palette.foreground,
    palette.background,
    palette.cursor,
    palette.cursorAccent,
    palette.selection,
    ...palette.ansi,
  ].map((colour) => rgb(colour.slice(0, 7)));
}

/** Flattens an overlay into `setOverlay`'s arrays. */
export function overlayArrays(overlay: Overlay): { cells: number[]; chars: (string | null)[] } {
  const cells: number[] = [];
  const chars: (string | null)[] = [];
  for (const cell of overlay.cells) {
    cells.push(
      cell.line,
      cell.col,
      cell.like.fg,
      cell.like.bg,
      cell.like.flags,
      cell.overdue ? 1 : 0,
    );
    chars.push(cell.chars);
  }
  return { cells, chars };
}

/** Desktop xterm keeps 5000 lines of scrollback (`TerminalPane.svelte`). */
export const SCROLLBACK_LINES = 5000;
