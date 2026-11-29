/**
 * What the predictor needs to know about terminal output beyond the cells:
 * whether text drawn next may be hidden (`Screen.concealing`), whether output
 * since the last look could have drawn hidden text or restored a saved cursor
 * (`Screen.takeHazard`), and where the shell's integration marks are.
 *
 * Desktop gets these from xterm parser hooks (`xtermScreen` and `shellMarks`
 * in @melonsmasher/noli-presentation/xterm). The native renderer has no such
 * hooks, so this scanner follows the same output with the same escape
 * sequence grammar (ECMA-48 as xterm.js parses it: C0 and C1 controls, ESC,
 * CSI with prefix, colon sub-parameters and intermediates, OSC ended by BEL,
 * ST or ESC, and DCS/SOS/PM/APC strings) and applies the same rules:
 *
 * - SGR (CSI m, no prefix or intermediates) tracks conceal (8/28) and the
 *   foreground and background colours; text in its own background colour
 *   is hidden too. Underline colour (58) arguments are skipped.
 * - RIS (ESC c) and DECSTR (CSI ! p) make the attributes plain.
 * - DECRC (ESC 8), SCORC (CSI u) and CSI ? 1048/1049 l restore a saved
 *   cursor and its attributes: unknown until an SGR settles them.
 * - A dynamic colour sequence (OSC 4, 10, 11, 12, 104, 110, 111, 112, and
 *   Kitty's OSC 21, which libghostty-vt implements and xterm does not)
 *   makes this renderer conceal forever: default-colour echo could be drawn
 *   invisibly while a prediction stays readable.
 * - OSC 133 ; B|C carrying `noli=<secret>` is the shell's own mark; any
 *   other is ignored, so a program can't forge one by printing it.
 *
 * `scan` hands output to the renderer in pieces split after each trusted
 * mark, so a mark is reported while the renderer's cursor is where the shell
 * emitted it.
 */

export type ShellMark = "input" | "command";

interface Attributes {
  /** `null`: unknown (a saved cursor was restored). */
  readonly conceal: boolean | null;
  /** "d" default, "p<index>" palette, "r<r>,<g>,<b>" direct, "?" unknown. */
  readonly fg: string;
  readonly bg: string;
}

type Param = number | number[];

const PLAIN: Attributes = { conceal: false, fg: "d", bg: "d" };
const UNKNOWN: Attributes = { conceal: null, fg: "?", bg: "?" };
/**
 * Dynamic colour sequences: xterm's (4, 10-12 and their resets) and Kitty's
 * colour protocol (21), which the native renderer (libghostty-vt) applies too,
 * so a program can make default-colour echo invisible with it.
 */
const RECOLOUR_OSC = new Set([4, 10, 11, 12, 21, 104, 110, 111, 112]);
/** xterm.js keeps at most this many parameters (and sub-parameters) per sequence. */
const MAX_PARAMS = 32;
/** OSC payload kept for dispatch; marks and colour sequences are far shorter. */
const MAX_OSC = 4096;

const enum State {
  Ground,
  Escape,
  EscapeIntermediate,
  CsiEntry,
  CsiParam,
  CsiIntermediate,
  CsiIgnore,
  Osc,
  /** DCS, SOS, PM or APC: its payload is skipped until ST. */
  String,
}

/** The colour an extended SGR colour (`38`/`48` and its arguments) selects, and how many parameters it used. */
function extendedColour(params: readonly Param[], at: number): [string, number] {
  const next = params[at + 1];
  if (Array.isArray(next)) {
    if (next[0] === 5) return [`p${next[1]}`, 1];
    if (next[0] === 2) return [`r${next.slice(-3).join(",")}`, 1];
    return ["?", 1];
  }
  if (next === 5) return [`p${String(params[at + 2])}`, 2];
  if (next === 2) return [`r${params.slice(at + 2, at + 5).join(",")}`, 4];
  return ["?", 1];
}

function applySgr(params: readonly Param[], before: Attributes): Attributes {
  if (params.length === 0) return PLAIN;
  let { conceal, fg, bg } = before;
  for (let at = 0; at < params.length; at++) {
    const param = params[at];
    if (param === undefined || Array.isArray(param)) continue;
    if (param === 0) ({ conceal, fg, bg } = PLAIN);
    else if (param === 8) conceal = true;
    else if (param === 28) conceal = false;
    else if (param >= 30 && param <= 37) fg = `p${param - 30}`;
    else if (param >= 90 && param <= 97) fg = `p${param - 82}`;
    else if (param === 39) fg = "d";
    else if (param >= 40 && param <= 47) bg = `p${param - 40}`;
    else if (param >= 100 && param <= 107) bg = `p${param - 92}`;
    else if (param === 49) bg = "d";
    else if (param === 38 || param === 48 || param === 58) {
      const [colour, used] = extendedColour(params, at);
      if (param === 38) fg = colour;
      else if (param === 48) bg = colour;
      at += used;
    }
  }
  return { conceal, fg, bg };
}

/** Text drawn with these attributes may be unseen: concealed, unknown, or in its own background colour. */
const hides = (attributes: Attributes) =>
  attributes.conceal !== false || (attributes.fg === attributes.bg && attributes.fg !== "d");

export class OutputScanner {
  private attributes = PLAIN;
  private hazard = false;
  /** A dynamic colour sequence was parsed: sticky for this renderer's lifetime. */
  private recoloured = false;

  private state = State.Ground;
  private prefix = "";
  private intermediates = "";
  private params: Param[] = [];
  /** The parameter being read, or its sub-parameters; -1 is an empty one. */
  private param = -1;
  private subparams: number[] | null = null;
  private osc = "";
  private oscLength = 0;

  /** `secret` is the terminal's shell-mark secret, `null` while unknown or without integration. */
  constructor(private readonly secret: () => string | null) {}

  get concealing(): boolean {
    return hides(this.attributes) || this.recoloured;
  }

  takeHazard(): boolean {
    const taken = this.hazard;
    this.hazard = false;
    return taken;
  }

  /** The renderer was reset outside its parser: attributes are plain again (`XtermScreen.reset`). */
  reset(): void {
    this.attributes = PLAIN;
    this.hazard = false;
  }

  /** The renderer's parser was reset too: forget any sequence cut off at the end of earlier output. */
  resetParser(): void {
    this.state = State.Ground;
    this.clearSequence();
  }

  /**
   * Scans `data` and passes it on to `write` in order, split right after each
   * trusted shell mark, which is reported to `mark` once everything up to it
   * was written.
   */
  scan(data: string, write: (chunk: string) => void, mark: (kind: ShellMark) => void): void {
    let flushed = 0;
    for (let at = 0; at < data.length; at++) {
      const found = this.next(data.charCodeAt(at));
      if (found === null) continue;
      write(data.slice(flushed, at + 1));
      flushed = at + 1;
      mark(found);
    }
    if (flushed < data.length) write(data.slice(flushed));
  }

  private clearSequence() {
    this.prefix = "";
    this.intermediates = "";
    this.params = [];
    this.param = -1;
    this.subparams = null;
    this.osc = "";
    this.oscLength = 0;
  }

  /** Feeds one UTF-16 code unit; returns a trusted mark that just ended. */
  private next(code: number): ShellMark | null {
    // Anywhere: CAN and SUB cancel a sequence, ESC starts one.
    if (code === 0x18 || code === 0x1a) {
      this.state = State.Ground;
      return null;
    }
    if (code === 0x1b) {
      const mark = this.state === State.Osc ? this.endOsc() : null;
      this.clearSequence();
      this.state = State.Escape;
      return mark;
    }
    // C1 controls, as xterm.js parses them in a decoded string: ST ends an
    // OSC (dispatching it) or a DCS/SOS/PM/APC string; any other C1 aborts a
    // string without dispatching it and acts as it would outside one.
    if (code >= 0x80 && code <= 0x9f) {
      const mark = this.state === State.Osc && code === 0x9c ? this.endOsc() : null;
      this.clearSequence();
      if (code === 0x9b) this.state = State.CsiEntry;
      else if (code === 0x9d) this.state = State.Osc;
      else if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f)
        this.state = State.String;
      else this.state = State.Ground;
      return mark;
    }
    switch (this.state) {
      case State.Ground:
        return null;
      case State.Escape:
        if (code < 0x20) return null;
        if (code <= 0x2f) {
          this.intermediates += String.fromCharCode(code);
          this.state = State.EscapeIntermediate;
        } else if (code === 0x5b) this.state = State.CsiEntry;
        else if (code === 0x5d) this.state = State.Osc;
        else if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f)
          this.state = State.String;
        else if (code <= 0x7e) {
          this.escape(code);
          this.state = State.Ground;
        }
        return null;
      case State.EscapeIntermediate:
        if (code < 0x20) return null;
        if (code <= 0x2f) this.intermediates += String.fromCharCode(code);
        else if (code <= 0x7e) {
          this.escape(code);
          this.state = State.Ground;
        }
        return null;
      case State.CsiEntry:
      case State.CsiParam:
      case State.CsiIntermediate:
      case State.CsiIgnore:
        this.csi(code);
        return null;
      case State.Osc:
        if (code === 0x07) {
          const mark = this.endOsc();
          this.state = State.Ground;
          return mark;
        }
        if (code >= 0x20) this.collectOsc(code);
        return null;
      case State.String:
        return null;
    }
  }

  private escape(final: number) {
    if (this.intermediates !== "") return;
    if (final === 0x63)
      this.attributes = PLAIN; // RIS
    else if (final === 0x38) this.unknown(); // DECRC
  }

  private csi(code: number) {
    if (code < 0x20 || code === 0x7f) return; // executed or ignored inside a CSI
    if (this.state === State.CsiIgnore) {
      if (code >= 0x40 && code <= 0x7e) this.state = State.Ground;
      return;
    }
    if (code >= 0x30 && code <= 0x3f) {
      if (this.state === State.CsiIntermediate) {
        this.state = State.CsiIgnore;
        return;
      }
      if (code >= 0x3c) {
        // A prefix is only valid first.
        if (this.state === State.CsiEntry) this.prefix = String.fromCharCode(code);
        else this.state = State.CsiIgnore;
        return;
      }
      this.state = State.CsiParam;
      if (code <= 0x39) {
        if (this.subparams !== null) {
          const last = this.subparams.length - 1;
          this.subparams[last] = Math.max(this.subparams[last]!, 0) * 10 + (code - 0x30);
        } else this.param = Math.max(this.param, 0) * 10 + (code - 0x30);
      } else if (code === 0x3a) {
        this.subparams ??= [];
        if (this.subparams.length < MAX_PARAMS) this.subparams.push(-1);
      } else this.pushParam();
      return;
    }
    if (code <= 0x2f) {
      this.intermediates += String.fromCharCode(code);
      this.state = State.CsiIntermediate;
      return;
    }
    // Final byte.
    if (this.state === State.CsiParam || this.params.length > 0) this.pushParam();
    this.dispatchCsi(code);
    this.state = State.Ground;
  }

  private pushParam() {
    if (this.params.length < MAX_PARAMS) {
      this.params.push(Math.max(this.param, 0));
      if (this.subparams !== null) this.params.push(this.subparams);
    }
    this.param = -1;
    this.subparams = null;
  }

  private dispatchCsi(final: number) {
    const { prefix, intermediates, params } = this;
    if (final === 0x6d && prefix === "" && intermediates === "") {
      this.attributes = applySgr(params, this.attributes);
      if (hides(this.attributes) || params.some((param) => param === 8)) this.hazard = true;
    } else if (final === 0x75 && prefix === "" && intermediates === "") {
      this.unknown(); // SCORC
    } else if (final === 0x70 && prefix === "" && intermediates === "!") {
      this.attributes = PLAIN; // DECSTR
    } else if (final === 0x6c && prefix === "?" && intermediates === "") {
      if (params.some((param) => param === 1048 || param === 1049)) this.unknown();
    }
  }

  private unknown() {
    this.attributes = UNKNOWN;
    this.hazard = true;
  }

  private collectOsc(code: number) {
    this.oscLength++;
    if (this.osc.length < MAX_OSC) this.osc += String.fromCharCode(code);
  }

  /** Dispatches the OSC just ended; returns a trusted shell mark. */
  private endOsc(): ShellMark | null {
    const payload = this.osc;
    const complete = this.oscLength <= MAX_OSC;
    this.osc = "";
    this.oscLength = 0;
    const split = payload.indexOf(";");
    const ident = split === -1 ? payload : payload.slice(0, split);
    if (!/^\d+$/.test(ident)) return null;
    const id = Number(ident);
    if (RECOLOUR_OSC.has(id)) {
      this.recoloured = true;
      this.hazard = true;
      return null;
    }
    if (id !== 133 || !complete || split === -1) return null;
    const [kind, ...params] = payload.slice(split + 1).split(";");
    const expected = this.secret();
    if (expected === null || !params.includes(`noli=${expected}`)) return null;
    if (kind === "B") return "input";
    if (kind === "C") return "command";
    return null;
  }
}
