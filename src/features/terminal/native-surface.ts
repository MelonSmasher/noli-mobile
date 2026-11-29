import type { Overlay } from "@melonsmasher/noli-presentation/terminal";

import { NoliTerminalNative } from "../../../modules/noli-terminal/src/native";
import type { TerminalPalette } from "../../ui/theme";
import { SCROLLBACK_LINES, overlayArrays, themeColors, type TerminalSurface } from "./surface";

/** A native terminal; its handle is what `NoliTerminalView` draws. */
export class NativeSurface implements TerminalSurface {
  readonly handle: number;

  constructor(cols: number, rows: number) {
    this.handle = NoliTerminalNative.create(cols, rows, SCROLLBACK_LINES);
    if (this.handle === 0) throw new Error("The terminal renderer could not be created.");
  }

  feed(data: string): string {
    return NoliTerminalNative.feed(this.handle, data);
  }

  reset(): void {
    NoliTerminalNative.reset(this.handle);
  }

  state(): readonly number[] {
    return NoliTerminalNative.state(this.handle);
  }

  row(line: number): [string[], number[]] | null {
    return NoliTerminalNative.row(this.handle, line);
  }

  setOverlay(overlay: Overlay): void {
    const { cells, chars } = overlayArrays(overlay);
    NoliTerminalNative.setOverlay(
      this.handle,
      cells,
      chars,
      overlay.caret?.line ?? -1,
      overlay.caret?.col ?? -1,
    );
  }

  setTheme(palette: TerminalPalette): void {
    NoliTerminalNative.setTheme(this.handle, themeColors(palette));
  }

  selectionText(): string | null {
    return NoliTerminalNative.selectionText(this.handle);
  }

  clearSelection(): void {
    NoliTerminalNative.clearSelection(this.handle);
  }

  scrollToBottom(): void {
    NoliTerminalNative.scrollToBottom(this.handle);
  }

  visibleText(): string {
    return NoliTerminalNative.visibleText(this.handle);
  }

  dispose(): void {
    NoliTerminalNative.destroy(this.handle);
  }
}
