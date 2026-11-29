import type { Screen, ScreenCell } from "@melonsmasher/noli-presentation/terminal";

import type { OutputScanner } from "./output-scanner";
import { STATE, StateFlag, type TerminalSurface } from "./surface";

/**
 * The predictor's `Screen` over a `TerminalSurface` (the native
 * Screen/Overlay adapter): cells, cursor and screen position come from the
 * renderer's own terminal state, concealment and hazards from the
 * `OutputScanner` that follows the same output.
 *
 * Reads are synchronous native calls, so they are cached until `invalidate`,
 * which the controller calls whenever the terminal may have changed: after
 * output was parsed, a reset or a resize, and before acting on input or a
 * timer. Rows are fetched whole on first use: the predictor walks the
 * cursor's row cell by cell.
 */
export class SurfaceScreen implements Screen {
  private values: readonly number[] | null = null;
  private readonly rowsCache = new Map<number, ScreenCell[] | null>();

  constructor(
    private readonly surface: TerminalSurface,
    private readonly scanner: OutputScanner,
  ) {}

  invalidate(): void {
    this.values = null;
    this.rowsCache.clear();
  }

  private get state(): readonly number[] {
    this.values ??= this.surface.state();
    return this.values;
  }

  get cols(): number {
    return this.state[STATE.cols]!;
  }

  get rows(): number {
    return this.state[STATE.rows]!;
  }

  get cursorX(): number {
    return this.state[STATE.cursorX]!;
  }

  get cursorLine(): number {
    return this.state[STATE.cursorLine]!;
  }

  get screenTop(): number {
    return this.state[STATE.screenTop]!;
  }

  get alternate(): boolean {
    return (this.state[STATE.flags]! & StateFlag.alternate) !== 0;
  }

  /** DECCKM: arrows and Home/End send their SS3 forms. */
  get applicationCursor(): boolean {
    return (this.state[STATE.flags]! & StateFlag.applicationCursor) !== 0;
  }

  get bracketedPaste(): boolean {
    return (this.state[STATE.flags]! & StateFlag.bracketedPaste) !== 0;
  }

  get concealing(): boolean {
    return this.scanner.concealing;
  }

  takeHazard(): boolean {
    return this.scanner.takeHazard();
  }

  cell(line: number, col: number): ScreenCell | undefined {
    if (col < 0 || col >= this.cols || line < 0) return undefined;
    let row = this.rowsCache.get(line);
    if (row === undefined) {
      const fetched = this.surface.row(line);
      row = fetched === null ? null : cells(fetched);
      this.rowsCache.set(line, row);
    }
    return row?.[col];
  }
}

function cells([chars, meta]: [string[], number[]]): ScreenCell[] {
  return chars.map((text, index) => ({
    chars: text,
    width: meta[index * 4]!,
    fg: meta[index * 4 + 1]!,
    bg: meta[index * 4 + 2]!,
    flags: meta[index * 4 + 3]!,
  }));
}
