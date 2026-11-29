import {
  EchoPredictor,
  TerminalSession,
  type Mode,
  type TerminalHost,
  type TerminalSessionState,
} from "@melonsmasher/noli-presentation/terminal";

import { toTerminalFailure } from "../../../modules/noli-runtime/src/terminal";
import { INTERRUPT, applyModifier, modifiedKey, type KeyName, type Modifier } from "./keys";
import { OutputScanner } from "./output-scanner";
import { PASTE_LIMIT_BYTES, encodePaste, type PasteResult } from "./paste";
import { SurfaceScreen } from "./screen";
import type { TerminalSurface } from "./surface";

/**
 * One terminal tab: a server PTY attached through Noli's
 * shared `TerminalSession` (stream, pipelined input, offset resume), drawn by
 * a `TerminalSurface`, with desktop's predictive echo. It is wired exactly as
 * desktop's `TerminalPane.svelte` wires xterm: the same session hooks, the
 * predictor fed the same events in the same order, Ctrl+C as
 * `terminal.interrupt`, a resize resetting predictions.
 *
 * It outlives the screen: the thread owns its terminals while the user moves
 * between Conversation, Changes and Agents, and only `close` (or the thread
 * being left or archived) releases the PTY.
 */

export type TerminalStatus =
  | "starting"
  | "live"
  | "reconnecting"
  | "exited"
  /** `terminal.missing`: reclaimed after the 120 s detached lease, or the host restarted. */
  | "missing"
  /** `terminal.limit`: the server already runs 16 terminals (shared with desktop). */
  | "limit"
  | "failed"
  | "closed";

export interface TerminalViewState {
  readonly status: TerminalStatus;
  /** The failure as the server or client described it (`failed`). */
  readonly error: string;
  /** A refused input (queue full, paste too large); cleared by the next accepted input. */
  readonly warning: string;
  /** The stream replaced the screen after a gap: output was lost while disconnected. */
  readonly gap: boolean;
  /** The server has no terminal stream: polled, prediction off. */
  readonly legacy: boolean;
  /** The one-shot modifier waiting for the next key. */
  readonly modifier: Modifier | null;
  readonly terminalId: string | null;
  /** Waiting for the view's first grid before opening the shell. */
  readonly waitingForGrid: boolean;
  /** The shell opened before the view measured its grid (it resizes when the grid arrives). */
  readonly unmeasured: boolean;
}

export interface TerminalControllerOptions {
  readonly machineId: string;
  readonly threadId: string;
  readonly host: TerminalHost;
  readonly surface: TerminalSurface;
  readonly cols: number;
  readonly rows: number;
  readonly mode: Mode;
  /** Start the shell with shell integration, which raw-mode prediction needs. */
  readonly shellIntegration: boolean;
  readonly now?: () => number;
}

/** Longest wait for the view's first grid before the shell opens at the best size known. */
export const GRID_WAIT_MS = 2500;

/** Early input refused whole: it would pass the session's input queue (the session's wording). */
const EARLY_QUEUE_FULL =
  "Terminal input queue is full. This input was not sent; Ctrl+C cancels the pending input.";

const INITIAL: TerminalViewState = {
  status: "starting",
  error: "",
  warning: "",
  gap: false,
  legacy: false,
  modifier: null,
  terminalId: null,
  waitingForGrid: false,
  unmeasured: false,
};

export class TerminalController {
  readonly machineId: string;
  readonly threadId: string;
  readonly surface: TerminalSurface;
  private readonly baseHost: TerminalHost;
  private readonly now: () => number;
  private readonly shellIntegration: boolean;
  private readonly encoder = new TextEncoder();
  private readonly listeners = new Set<(state: TerminalViewState) => void>();
  private mode: Mode;
  private dimensions: { cols: number; rows: number };

  private scanner!: OutputScanner;
  private screenView!: SurfaceScreen;
  private echo!: EchoPredictor;
  private session!: TerminalSession;
  /** The predictor's next timing gate (stall, overdue), on the host's clock. */
  private tick: unknown;
  private rendered = false;
  /** The view reported its grid at least once. */
  private measured = false;
  /** `startWhenMeasured` waits for the view's first grid, at most `GRID_WAIT_MS`. */
  private awaitingGrid = false;
  private gridTimer: unknown;
  /** The current session was started (`start`), so it owns a PTY or is opening one. */
  private started = false;
  /** The current session's `terminal.open` succeeded: input goes straight to it. */
  private opened = false;
  /** Bumped per session; a late `terminal.open` of a replaced one changes nothing. */
  private generation = 0;
  /** Input given before the current session's PTY opened, sent in order once it does. */
  private readonly early: { bytes: Uint8Array; data: string }[] = [];
  private earlyBytes = 0;
  /** The latest failure code the session saw, to tell `missing` and `limit` from other errors. */
  private failureCode: string | null = null;
  private current: TerminalViewState = INITIAL;

  constructor(options: TerminalControllerOptions) {
    this.machineId = options.machineId;
    this.threadId = options.threadId;
    this.surface = options.surface;
    this.baseHost = options.host;
    this.now = options.now ?? (() => performance.now());
    this.shellIntegration = options.shellIntegration;
    this.mode = options.mode;
    this.dimensions = { cols: options.cols, rows: options.rows };
    this.attach();
  }

  get state(): TerminalViewState {
    return this.current;
  }

  /** The predictor's view of the renderer, for tests and the key bar's mode checks. */
  get screen(): SurfaceScreen {
    return this.screenView;
  }

  subscribe(listener: (state: TerminalViewState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(update: Partial<TerminalViewState>) {
    this.current = { ...this.current, ...update };
    for (const listener of this.listeners) listener(this.current);
  }

  /** The host as this terminal's session sees it: failures are noted so `missing` and `limit` show as such. */
  private observedHost(): TerminalHost {
    const base = this.baseHost;
    const generation = ++this.generation;
    const note = (error: unknown) => {
      this.failureCode = toTerminalFailure(error).code;
    };
    return {
      ...base,
      call: (async (machineId: string, command: Parameters<TerminalHost["call"]>[1]) => {
        let result;
        try {
          result = await base.call(machineId, command);
        } catch (error) {
          note(error);
          // A shell that never opened takes nothing typed for it.
          if (command.command === "terminal.open" && generation === this.generation)
            this.dropEarly();
          throw error;
        }
        // The PTY exists: early input goes to the session, which sends it in order.
        if (command.command === "terminal.open" && generation === this.generation) {
          this.opened = true;
          for (const { bytes, data } of this.early.splice(0)) this.session.input(bytes, data);
          this.earlyBytes = 0;
        }
        return result;
      }) as TerminalHost["call"],
      open: (machineId, request, handler, failed) =>
        base.open(
          machineId,
          request,
          (event) => {
            if (event.kind === "ended" && event.end.reason === "failed") {
              this.failureCode = event.end.error.code;
            }
            handler(event);
          },
          (error) => {
            note(error);
            failed?.(error);
          },
        ),
      setTimeout: (run, ms) => base.setTimeout(run, ms),
      clearTimeout: (handle) => base.clearTimeout(handle),
      now: () => base.now(),
    };
  }

  /** A new session, scanner and predictor over the surface (start, restart). */
  private attach() {
    this.opened = false;
    this.scanner = new OutputScanner(() => this.session.shellMark);
    this.screenView = new SurfaceScreen(this.surface, this.scanner);
    this.echo = new EchoPredictor(this.mode, this.now);
    this.rendered = false;
    this.failureCode = null;
    const screen = this.screenView;
    const echo = this.echo;
    let legacy = false;
    this.session = new TerminalSession(
      this.machineId,
      this.threadId,
      this.dimensions.cols,
      this.dimensions.rows,
      async (data) => this.write(data, () => legacy),
      (state) => this.sessionChanged(state),
      this.observedHost(),
      {
        // The replayed output carries its own marks.
        reset: () => {
          this.surface.reset();
          this.scanner.reset();
          this.scanner.resetParser();
          screen.invalidate();
          echo.inputEnded();
          echo.reset();
          // The first snapshot of a new stream is not a gap; a later one replaced lost output.
          if (this.rendered) this.publish({ gap: true });
          this.paint();
        },
        inputQueued: (text, end) => {
          if (legacy) return;
          screen.invalidate();
          // Binary input (a mouse report) may be bound to anything: it ends the line editor's turn.
          if (text === null) echo.inputEnded();
          else echo.typed(text, end, screen);
          this.paint();
        },
        outputFence: (bytes, discipline, data) => echo.outputFence(bytes, discipline, data),
        inputState: (state) => {
          if (legacy) return;
          screen.invalidate();
          echo.inputState(state, screen);
          this.paint();
        },
        rtt: (ms) => echo.writeRtt(ms),
        legacy: () => {
          legacy = true;
          echo.reset();
          this.clearOverlay();
          this.publish({ legacy: true });
        },
      },
      this.shellIntegration,
    );
  }

  /** Renders output: scanned for marks and concealment, parsed by the surface, then checked by the predictor. */
  private write(data: string, legacy: () => boolean): Promise<void> {
    const screen = this.screenView;
    let replies = "";
    this.scanner.scan(
      data,
      (chunk) => {
        replies += this.surface.feed(chunk);
      },
      (kind) => {
        if (legacy()) return;
        screen.invalidate();
        if (kind === "input") this.echo.inputStarted(screen);
        else this.echo.inputEnded();
        this.paint();
      },
    );
    this.rendered = true;
    screen.invalidate();
    if (!legacy()) {
      this.echo.outputParsed(screen);
      this.paint();
    }
    // The terminal's answers to queries go back as input, as xterm's onData sends them.
    if (replies !== "") this.send(replies);
    return Promise.resolve();
  }

  private sessionChanged(state: TerminalSessionState) {
    const common = { warning: state.warning, terminalId: this.session.terminalId };
    if (state.exited) {
      this.echo.reset();
      this.paint();
      this.publish({ ...common, status: "exited" });
    } else if (state.error) {
      const status =
        this.failureCode === "terminal.missing"
          ? "missing"
          : this.failureCode === "terminal.limit"
            ? "limit"
            : "failed";
      this.publish({ ...common, status, error: state.error });
    } else if (state.reconnecting) {
      this.publish({ ...common, status: "reconnecting" });
    } else if (this.session.terminalId !== null) {
      this.publish({ ...common, status: "live", error: "" });
    } else {
      this.publish(common);
    }
  }

  private paint() {
    this.baseHost.clearTimeout(this.tick);
    this.tick = undefined;
    if (this.current.legacy) return;
    const screen = this.screenView;
    this.surface.setOverlay(this.echo.overlay(screen));
    const next = this.echo.nextTick();
    if (next !== null) {
      this.tick = this.baseHost.setTimeout(() => {
        screen.invalidate();
        this.echo.tick(screen);
        this.paint();
      }, next);
    }
  }

  private clearOverlay() {
    this.baseHost.clearTimeout(this.tick);
    this.tick = undefined;
    this.surface.setOverlay({ cells: [], caret: null });
  }

  private send(data: string) {
    this.input(this.encoder.encode(data), data);
  }

  /**
   * Input for the shell. Until its PTY has opened it is held here, so an
   * interrupt can still discard it, and refused whole once it would pass
   * the session's 256 KiB queue, as the session refuses it.
   */
  private input(bytes: Uint8Array, data: string) {
    if (this.opened) {
      this.session.input(bytes, data);
      return;
    }
    if (this.earlyBytes + bytes.length > PASTE_LIMIT_BYTES) {
      this.publish({ warning: EARLY_QUEUE_FULL });
      return;
    }
    this.early.push({ bytes, data });
    this.earlyBytes += bytes.length;
    if (this.current.warning === EARLY_QUEUE_FULL) this.publish({ warning: "" });
  }

  private dropEarly() {
    this.early.length = 0;
    this.earlyBytes = 0;
  }

  async start(): Promise<void> {
    this.started = true;
    this.baseHost.clearTimeout(this.gridTimer);
    this.gridTimer = undefined;
    this.publish({
      ...INITIAL,
      modifier: this.current.modifier,
      unmeasured: !this.measured,
    });
    await this.session.start();
    // The session reports only problems; opened without one, it is live.
    if (this.current.status === "starting" && this.session.terminalId !== null)
      this.publish({ status: "live", terminalId: this.session.terminalId });
  }

  /**
   * Starts once the view has measured its grid, so the PTY opens at the
   * size the renderer draws (desktop fits xterm before opening, too). A
   * shell started at another width draws its prompt for that width; the
   * resize that follows makes zsh redraw by row counts the renderer's
   * reflow no longer matches, garbling the prompt and the typed line.
   *
   * The wait is bounded: a view that has not laid out after
   * `GRID_WAIT_MS` gets a shell at the best size known, which the first
   * grid then resizes. A shell that may draw its first prompt for the
   * wrong width is better than a terminal that never opens; the screen
   * says so meanwhile (`unmeasured`).
   */
  startWhenMeasured(): void {
    if (this.measured) {
      void this.start();
      return;
    }
    this.awaitingGrid = true;
    this.publish({ waitingForGrid: true });
    this.baseHost.clearTimeout(this.gridTimer);
    this.gridTimer = this.baseHost.setTimeout(() => {
      this.gridTimer = undefined;
      if (!this.awaitingGrid) return;
      this.awaitingGrid = false;
      void this.start();
    }, GRID_WAIT_MS);
  }

  /** Typed text or a hardware key from the native view. Ctrl+C (ETX) interrupts. */
  type(text: string): void {
    const data = applyModifier(text, this.current.modifier);
    if (this.current.modifier !== null) this.publish({ modifier: null });
    if (data === INTERRUPT) {
      void this.interrupt();
      return;
    }
    this.send(data);
  }

  /** A key-bar key, encoded for the terminal's current cursor-key mode. */
  key(key: KeyName): void {
    this.screenView.invalidate();
    const data = modifiedKey(key, this.current.modifier, this.screenView.applicationCursor);
    if (this.current.modifier !== null) this.publish({ modifier: null });
    this.send(data);
  }

  toggleModifier(modifier: Modifier): void {
    this.publish({ modifier: this.current.modifier === modifier ? null : modifier });
  }

  /** `terminal.interrupt`: fences and discards queued input, unlike a `\x03` write. */
  async interrupt(): Promise<void> {
    if (this.current.modifier !== null) this.publish({ modifier: null });
    this.echo.inputEnded();
    this.echo.reset();
    this.paint();
    // Before the PTY exists (waiting for the grid, or `terminal.open` in
    // flight), interrupting discards what was typed for it.
    if (!this.opened) {
      this.dropEarly();
      return;
    }
    await this.session.interrupt();
  }

  /** Clipboard text: refused whole when larger than the input queue. */
  paste(text: string): PasteResult {
    this.screenView.invalidate();
    const result = encodePaste(text, this.screenView.bracketedPaste);
    if (result.kind === "too_large") {
      const kib = Math.ceil(result.bytes / 1024);
      this.publish({
        warning: `This paste is ${kib} KiB; the terminal takes at most 256 KiB at once. Nothing was sent.`,
      });
    } else if (result.kind === "send") {
      this.input(result.bytes, result.data);
    }
    return result;
  }

  /** The view measured a new grid (keyboard shown or hidden, font size); `replies` is its size report, if any. */
  resize(cols: number, rows: number, replies = ""): void {
    const first = !this.measured;
    this.measured = true;
    if (this.awaitingGrid && !this.started) {
      // No session has started: a new one opens the PTY at this grid.
      this.awaitingGrid = false;
      this.dimensions = { cols, rows };
      this.session.dispose();
      this.attach();
      void this.start();
      if (replies !== "") this.send(replies);
      return;
    }
    if (first && this.current.unmeasured) this.publish({ unmeasured: false });
    if (cols === this.dimensions.cols && rows === this.dimensions.rows && replies === "") return;
    this.dimensions = { cols, rows };
    this.screenView.invalidate();
    this.echo.reset();
    this.paint();
    this.session.resize(cols, rows);
    if (replies !== "") this.send(replies);
  }

  setMode(mode: Mode): void {
    this.mode = mode;
    this.echo.setMode(mode);
    this.screenView.invalidate();
    this.paint();
  }

  /**
   * A new shell after exit, `missing` or a failure; the old PTY, if any, is
   * closed first, and input not yet sent to it is discarded. Before the
   * view's first grid it waits for it too.
   */
  async restart(): Promise<void> {
    this.session.dispose();
    // Input waiting for the old shell is not replayed into the new one; only
    // the first grid's replacement of a never-started session keeps it.
    this.dropEarly();
    this.baseHost.clearTimeout(this.tick);
    this.surface.reset();
    this.attach();
    this.publish({ gap: false, legacy: false, error: "", warning: "" });
    if (this.awaitingGrid) {
      // Still waiting for the first grid: the new session waits with it.
      this.started = false;
      this.publish({ ...INITIAL, modifier: this.current.modifier, waitingForGrid: true });
      return;
    }
    await this.start();
  }

  /** Explicit close: releases the PTY. The surface stays until `dispose`. */
  close(): void {
    this.session.dispose();
    this.clearOverlay();
    this.publish({ status: "closed" });
  }

  /** Closes the PTY and frees the renderer. */
  dispose(): void {
    this.baseHost.clearTimeout(this.gridTimer);
    this.awaitingGrid = false;
    this.dropEarly();
    if (this.current.status !== "closed") this.close();
    this.listeners.clear();
    this.surface.dispose();
  }
}
