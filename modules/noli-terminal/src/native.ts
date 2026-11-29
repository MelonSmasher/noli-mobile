import { requireNativeModule, requireNativeView } from "expo";
import type { ComponentType } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

export { StateFlag } from "./state";

/**
 * The native terminal module both platforms implement (`NoliTerminalModule`
 * in Swift and Kotlin) over one shared C++ core (`cpp/TerminalCore.h`) on
 * libghostty-vt. A terminal is a numbered handle: JavaScript feeds it and
 * reads the predictor's `Screen` from it synchronously (JSI functions on the
 * JavaScript thread), and a `NoliTerminalView` bound to the handle draws it
 * on the UI thread.
 */
export interface NoliTerminalNativeModule {
  /** A new terminal; 0 when the core could not be created. */
  create(cols: number, rows: number, scrollbackLines: number): number;
  /** Frees it; views bound to it draw nothing until rebound. Unknown handles are ignored. */
  destroy(handle: number): void;
  /** Parses output; returns the terminal's answers to queries in it, for the PTY. */
  feed(handle: number, data: string): string;
  /** Full reset (RIS), clearing the overlay and the selection. */
  reset(handle: number): void;
  /**
   * `[cols, rows, cursorX, cursorLine, screenTop, viewportTop, flags, generation]`,
   * `flags` as `StateFlag`. Lines are absolute buffer lines.
   */
  state(handle: number): number[];
  /**
   * The cells of an absolute line: `[chars, meta]`, `meta` being
   * `[width, fg, bg, flags]` per cell; `null` outside the buffer.
   */
  row(handle: number, line: number): [string[], number[]] | null;
  /**
   * Replaces the overlay. `cells` is `[line, col, fg, bg, flags, overdue]`
   * per cell and `chars` its text (`null`: unknown); `caretLine` is -1 for no caret.
   */
  setOverlay(
    handle: number,
    cells: number[],
    chars: (string | null)[],
    caretLine: number,
    caretCol: number,
  ): void;
  /** `[foreground, background, cursor, cursorAccent, selection, ...ansi0to15]`, 0xRRGGBB. */
  setTheme(handle: number, colors: number[]): void;
  selectionText(handle: number): string | null;
  clearSelection(handle: number): void;
  scrollToBottom(handle: number): void;
  /** The viewport as plain text, one line per row. */
  visibleText(handle: number): string;
  /**
   * Rendering measurements of the views bound to `handle`, newest last:
   * `inputToPaintMs` from a key event the view emitted to the first frame
   * drawn after the terminal next changed, and `frameMs` per drawn frame.
   */
  stats(handle: number): { inputToPaintMs: number[]; frameMs: number[]; frames: number };
  /** Puts text on the system clipboard (Copy of a selection). */
  copyText(text: string): void;
  /** The clipboard's text, or `null` (Paste). */
  pasteText(): Promise<string | null>;
}

export interface TerminalInputEvent {
  /** What the user typed or a key produced, as terminal input (Return "\r", Backspace "\x7f"). */
  readonly data: string;
}

export interface TerminalResizeEvent {
  readonly cols: number;
  readonly rows: number;
  /** Any in-band size report the resize produced, for the PTY. */
  readonly replies: string;
}

export interface TerminalSelectionEvent {
  /** Whether a selection exists now. */
  readonly active: boolean;
  /** Where to anchor the selection actions, in view points. */
  readonly x: number;
  readonly y: number;
}

export interface TerminalLinkEvent {
  /** The OSC 8 target of the tapped cell, unvalidated. */
  readonly uri: string;
}

export interface NoliTerminalViewProps extends ViewProps {
  /** The terminal to draw; 0 draws the background only. */
  readonly handle: number;
  /** PostScript name of the bundled font. */
  readonly fontFamily: string;
  readonly fontSize: number;
  /** Holds the keyboard (first responder / input focus) while true. */
  readonly focused: boolean;
  readonly onInput?: (event: NativeSyntheticEvent<TerminalInputEvent>) => void;
  readonly onResize?: (event: NativeSyntheticEvent<TerminalResizeEvent>) => void;
  readonly onSelection?: (event: NativeSyntheticEvent<TerminalSelectionEvent>) => void;
  readonly onLink?: (event: NativeSyntheticEvent<TerminalLinkEvent>) => void;
  /** A tap outside selection and links: the screen focuses the terminal. */
  readonly onPress?: () => void;
}

export const NoliTerminalNative = requireNativeModule<NoliTerminalNativeModule>("NoliTerminal");

export const NoliTerminalView: ComponentType<NoliTerminalViewProps> =
  requireNativeView("NoliTerminal");
