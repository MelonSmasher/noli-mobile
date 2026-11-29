import type { Overlay } from "@melonsmasher/noli-presentation/terminal";
import { Terminal } from "@xterm/headless";

import { OutputScanner, type ShellMark } from "../output-scanner";
import { SurfaceScreen } from "../screen";
import { StateFlag, type TerminalSurface } from "../surface";

/**
 * A `TerminalSurface` over headless xterm, for tests: a real terminal
 * emulator behind the interface the native renderer implements, reporting
 * cells the way desktop's `xtermScreen` reads them.
 */

const BOLD = 1,
  ITALIC = 2,
  UNDERLINE = 4,
  INVERSE = 8,
  DIM = 16,
  INVISIBLE = 32,
  STRIKETHROUGH = 64,
  OVERLINE = 128,
  BLINK = 256;
const RGB = 1 << 24;

/**
 * Headless xterm parses asynchronously; its core's synchronous entry point
 * (private API, present in 6.0.0) matches the native renderer, which parses
 * before `feed` returns.
 */
export function writeSync(term: Terminal, data: string): void {
  const core: unknown = Reflect.get(term, "_core");
  if (
    typeof core !== "object" ||
    core === null ||
    !("writeSync" in core) ||
    typeof core.writeSync !== "function"
  ) {
    throw new Error("@xterm/headless no longer has _core.writeSync");
  }
  core.writeSync(data);
}

export class XtermSurface implements TerminalSurface {
  readonly term: Terminal;
  overlays: Overlay[] = [];
  disposed = false;
  private generation = 0;
  private replies = "";

  constructor(cols: number, rows: number) {
    this.term = new Terminal({
      cols,
      rows,
      scrollback: 5000,
      allowProposedApi: true,
      logLevel: "off",
    });
    this.term.onData((data) => {
      this.replies += data;
    });
  }

  feed(data: string): string {
    writeSync(this.term, data);
    this.generation++;
    const replies = this.replies;
    this.replies = "";
    return replies;
  }

  reset(): void {
    this.term.reset();
    this.generation++;
  }

  state(): readonly number[] {
    const buffer = this.term.buffer.active;
    const modes = this.term.modes;
    const flags =
      (buffer.type === "alternate" ? StateFlag.alternate : 0) |
      StateFlag.cursorVisible |
      (modes.applicationCursorKeysMode ? StateFlag.applicationCursor : 0) |
      (modes.bracketedPasteMode ? StateFlag.bracketedPaste : 0) |
      (modes.mouseTrackingMode !== "none" ? StateFlag.mouseTracking : 0);
    return [
      this.term.cols,
      this.term.rows,
      buffer.cursorX,
      buffer.baseY + buffer.cursorY,
      buffer.baseY,
      buffer.viewportY,
      flags,
      this.generation,
    ];
  }

  row(line: number): [string[], number[]] | null {
    const row = this.term.buffer.active.getLine(line);
    if (!row) return null;
    const chars: string[] = [];
    const meta: number[] = [];
    const scratch = this.term.buffer.active.getNullCell();
    for (let col = 0; col < this.term.cols; col++) {
      const cell = row.getCell(col, scratch)!;
      const colour = (fg: boolean) => {
        if (fg ? cell.isFgDefault() : cell.isBgDefault()) return -1;
        const value = fg ? cell.getFgColor() : cell.getBgColor();
        return (fg ? cell.isFgRGB() : cell.isBgRGB()) ? value | RGB : value;
      };
      const flags =
        (cell.isBold() ? BOLD : 0) |
        (cell.isItalic() ? ITALIC : 0) |
        (cell.isUnderline() ? UNDERLINE : 0) |
        (cell.isInverse() ? INVERSE : 0) |
        (cell.isDim() ? DIM : 0) |
        (cell.isInvisible() ? INVISIBLE : 0) |
        (cell.isStrikethrough() ? STRIKETHROUGH : 0) |
        (cell.isOverline() ? OVERLINE : 0) |
        (cell.isBlink() ? BLINK : 0);
      chars.push(cell.getChars());
      meta.push(cell.getWidth(), colour(true), colour(false), flags);
    }
    return [chars, meta];
  }

  setOverlay(overlay: Overlay): void {
    this.overlays.push(overlay);
  }

  get overlay(): Overlay | undefined {
    return this.overlays.at(-1);
  }

  setTheme(): void {}

  /** Headless xterm has no selection; selection is the native views' (their own tests). */
  selectionText(): string | null {
    return null;
  }

  clearSelection(): void {}

  scrollToBottom(): void {
    this.term.scrollToBottom();
  }

  visibleText(): string {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.term.rows; row++) {
      lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    }
    return lines.join("\n");
  }

  dispose(): void {
    this.disposed = true;
    this.term.dispose();
  }
}

/**
 * Stand-ins for desktop's xterm `Terminal`, `xtermScreen` and `shellMarks`
 * built from the app's own pieces: output goes through the `OutputScanner`
 * (marks, concealment, hazards) into a surface, and the screen is the app's
 * `SurfaceScreen`. Desktop's test vectors run unchanged on top of them, so
 * they exercise the mobile pipeline rather than xterm's parser hooks.
 */
export class MobileTerminal {
  readonly surface: XtermSurface;
  readonly scanner: OutputScanner;
  private secret: () => string | null = () => null;
  private mark: ((kind: ShellMark) => void) | null = null;
  private readonly screens: SurfaceScreen[] = [];

  constructor(options: { cols: number; rows: number; allowProposedApi?: boolean }) {
    this.surface = new XtermSurface(options.cols, options.rows);
    this.scanner = new OutputScanner(() => this.secret());
  }

  get buffer() {
    return this.surface.term.buffer;
  }

  /** xterm's `Terminal.reset`: the renderer and its parser start over; the scanner's attributes are the screen's to reset. */
  reset(): void {
    this.surface.reset();
    this.scanner.resetParser();
    this.invalidate();
  }

  dispose(): void {
    this.surface.dispose();
  }

  write(data: string, done?: () => void): void {
    this.scanner.scan(
      data,
      (chunk) => {
        this.surface.feed(chunk);
        this.invalidate();
      },
      (kind) => this.mark?.(kind),
    );
    this.invalidate();
    done?.();
  }

  invalidate(): void {
    for (const screen of this.screens) screen.invalidate();
  }

  screen(): SurfaceScreen & { reset(): void; dispose(): void } {
    const screen = new SurfaceScreen(this.surface, this.scanner);
    this.screens.push(screen);
    return Object.assign(screen, {
      reset: () => this.scanner.reset(),
      dispose: () => undefined,
    });
  }

  marks(secret: () => string | null, mark: (kind: ShellMark) => void): { dispose(): void } {
    this.secret = secret;
    this.mark = (kind) => {
      this.invalidate();
      mark(kind);
    };
    return { dispose: () => (this.mark = null) };
  }
}

export const xtermScreen = (term: MobileTerminal) => term.screen();

export const shellMarks = (
  term: MobileTerminal,
  secret: () => string | null,
  mark: (kind: ShellMark) => void,
) => term.marks(secret, mark);
