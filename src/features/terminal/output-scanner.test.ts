import { shellMarks, xtermScreen } from "@melonsmasher/noli-presentation/xterm";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import { Terminal } from "@xterm/headless";

import { OutputScanner, type ShellMark } from "./output-scanner";
import { writeSync } from "./testing/xterm-surface";

// The scanner must agree with desktop's `xtermScreen`/`shellMarks`, which
// observe xterm's own parser, on every byte sequence: the same concealment,
// the same hazards and the same trusted marks at the same cursor positions.
// Each case is run through both, chunk by chunk, comparing after every chunk.

const SECRET = "4f1c9e";

interface Observation {
  concealing: boolean;
  hazard: boolean;
  marks: string[];
}

function desktop(chunks: readonly string[]): Observation[] {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true, logLevel: "off" });
  // Headless xterm has the parser and buffer API xtermScreen reads.
  const xterm = term as unknown as XtermTerminal;
  const screen = xtermScreen(xterm);
  const marks: string[] = [];
  shellMarks(
    xterm,
    () => SECRET,
    (kind) => marks.push(`${kind}@${term.buffer.active.cursorX}`),
  );
  const write = (data: string) => writeSync(term, data);
  return chunks.map((chunk) => {
    marks.length = 0;
    write(chunk);
    return { concealing: screen.concealing, hazard: screen.takeHazard(), marks: [...marks] };
  });
}

function mobile(chunks: readonly string[]): Observation[] {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true, logLevel: "off" });
  const scanner = new OutputScanner(() => SECRET);
  const marks: string[] = [];
  const write = (data: string) => writeSync(term, data);
  return chunks.map((chunk) => {
    marks.length = 0;
    scanner.scan(chunk, write, (kind: ShellMark) =>
      marks.push(`${kind}@${term.buffer.active.cursorX}`),
    );
    return { concealing: scanner.concealing, hazard: scanner.takeHazard(), marks: [...marks] };
  });
}

const mark = (kind: string, secret = SECRET, end = "\x07") =>
  `\x1b]133;${kind};noli=${secret}${end}`;

const CASES: readonly (readonly string[])[] = [
  ["plain text", "\r\nmore"],
  ["\x1b[8mhidden", "\x1b[28mshown"],
  ["\x1b[30;40mx", "\x1b[0m"],
  ["\x1b[38;5;8;48;5;8mx", "\x1b[39;49m"],
  ["\x1b[38:5:8m\x1b[48:5:8mx"],
  ["\x1b[38;2;1;2;3;48;2;1;2;3mx"],
  ["\x1b[38:2::1:2:3m\x1b[48:2::1:2:3m"],
  ["\x1b[58;5;8m", "\x1b[58:5:8mx"],
  ["\x1b[1;8", "m", "x\x1b[m"],
  ["\x1b7\x1b[90mtoken\x1b[39m\x1b8", "\x1b[K"],
  ["\x1b[s\x1b[u", "\x1b[0m"],
  ["\x1b[?1049h\x1b[?1049l", "\x1b[m"],
  ["\x1b[?1048l", "\x1b[?25l"],
  ["\x1b#8", "\x1b(B"],
  ["\x1bc", "\x1b[!p"],
  ["\x1b]11;#000\x07"],
  ["\x1b]4;1;#fff\x1b\\"],
  ["\x1b]104\x07", "after"],
  ["\x1b]110\x07"],
  ["\x1b]0;title\x07", "\x1b]2;x\x1b\\"],
  ["> ", mark("B"), "ls", mark("C"), "\r\n"],
  ["> ", mark("B", "guess"), mark("B", ""), "\x1b]133;B\x07"],
  ["> \x1b]133;B;no", `li=${SECRET}\x07x`],
  ["a", mark("B", SECRET, "\x1b\\"), "b"],
  ["\x1b]133;A\x07", mark("A")],
  ["\x1bP1$r0m\x1b\\", "\x1b[8m\x1b[0m"],
  ["\x1b_payload\x1b[8m", "\x1b\\x"],
  ["\x1b[1;2\x18m", "\x1b[8\x1am"],
  ["\x1b[?8m", "\x1b[>8m", "\x1b[ 8m"],
  ["\u009b8m", "\u009b0m", "\u009d11;#000\u009c"],
  ["\x1b[8\x07m"],
  ["\x1b[" + "1;".repeat(40) + "8m"],
];

test("concealment, hazards and marks match desktop's xterm observers", () => {
  for (const chunks of CASES) {
    expect({ chunks, result: mobile(chunks) }).toEqual({ chunks, result: desktop(chunks) });
  }
});

/** A small deterministic PRNG, so a failure names a reproducible case. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const TOKENS = [
  "a",
  " ",
  "\r\n",
  "\x1b",
  "[",
  "]",
  "8",
  "m",
  ";",
  ":",
  "0",
  "2",
  "5",
  "3",
  "4",
  "9",
  "28",
  "38",
  "48",
  "58",
  "?",
  "1049",
  "1048",
  "h",
  "l",
  "u",
  "7",
  "c",
  "!",
  "p",
  "\x07",
  "\\",
  "133",
  "B",
  "C",
  "noli=",
  SECRET,
  "11",
  "104",
  "P",
  "_",
  "\x18",
  "#",
  "(",
  "\u009b",
  "\u009d",
  "\u009c",
  "\t",
  "\x7f",
  "x",
];

/** Kitty's OSC 21: libghostty-vt recolours with it and xterm ignores it, so parity with xterm stops there. */
const KITTY_COLOUR = /(\x1b\]|\u009d)21(;|\x07|\x1b|\u009c)/;

test("random escape-heavy output matches desktop's xterm observers", () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const next = random(seed);
    const chunks: string[] = [];
    for (let chunk = 0; chunk < 4; chunk++) {
      let data = "";
      for (let token = 0; token < 24; token++) data += TOKENS[Math.floor(next() * TOKENS.length)];
      chunks.push(data);
    }
    if (KITTY_COLOUR.test(chunks.join(""))) continue;
    expect({ seed, chunks, result: mobile(chunks) }).toEqual({
      seed,
      chunks,
      result: desktop(chunks),
    });
  }
});

test("output is passed on whole and in order, split only after a trusted mark", () => {
  const scanner = new OutputScanner(() => SECRET);
  const pieces: string[] = [];
  const marks: ShellMark[] = [];
  const data = `> ${mark("B")}ls${mark("C")}\r\nout${mark("B", "x")}`;
  scanner.scan(
    data,
    (chunk) => pieces.push(chunk),
    (kind) => marks.push(kind),
  );
  expect(pieces.join("")).toBe(data);
  expect(pieces).toEqual([`> ${mark("B")}`, `ls${mark("C")}`, `\r\nout${mark("B", "x")}`]);
  expect(marks).toEqual(["input", "command"]);
});

test("without a secret no mark is trusted", () => {
  const scanner = new OutputScanner(() => null);
  const marks: ShellMark[] = [];
  scanner.scan(
    `> ${mark("B")}`,
    () => undefined,
    (kind) => marks.push(kind),
  );
  expect(marks).toEqual([]);
});

test("Kitty's colour protocol (OSC 21) hides echo as surely as xterm's, so it disables prediction", () => {
  for (const sequence of [
    "\x1b]21;foreground=rgb:00/00/00\x1b\\",
    "\x1b]21;background=#ffffff\x07",
    "\u009d21;foreground=?\u009c",
  ]) {
    const scanner = new OutputScanner(() => SECRET);
    scanner.scan(
      `> ${sequence}`,
      () => undefined,
      () => undefined,
    );
    expect(scanner.concealing).toBe(true);
    expect(scanner.takeHazard()).toBe(true);
  }
  // A prefix of 21 is not 21.
  const other = new OutputScanner(() => SECRET);
  other.scan(
    "\x1b]211;x\x07\x1b]2;title\x07",
    () => undefined,
    () => undefined,
  );
  expect(other.concealing).toBe(false);
});
