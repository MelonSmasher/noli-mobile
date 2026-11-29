import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { run, type RunResult } from "./process";

/** Hand-written native code may live only in local Expo modules and config plugins. */
export const NATIVE_ROOTS = ["modules", "plugins"] as const;
// `vendor`: verified third-party releases (generated UniFFI bindings), not hand-written code.
const EXCLUDED_DIRECTORIES = new Set([
  ".expo",
  "build",
  "DerivedData",
  "node_modules",
  "Pods",
  "vendor",
]);

export interface NativeSources {
  readonly swift: readonly string[];
  readonly kotlin: readonly string[];
}

export function findNativeSources(root: string): NativeSources {
  const swift: string[] = [];
  const kotlin: string[] = [];
  const visit = (relative: string) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, relative), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRECTORIES.has(entry.name)) visit(child);
      } else if (entry.name.endsWith(".swift")) {
        swift.push(child);
      } else if (entry.name.endsWith(".kt") || entry.name.endsWith(".kts")) {
        kotlin.push(child);
      }
    }
  };
  for (const nativeRoot of NATIVE_ROOTS) visit(nativeRoot);
  return { swift, kotlin };
}

export interface LintCommand {
  readonly tool: "swiftlint" | "ktlint" | "detekt";
  readonly args: readonly string[];
}

/**
 * One command per language that has sources. A language without sources gets
 * no command, and the report states that its linters are inactive because no
 * sources exist; adding the first Swift or Kotlin file activates them.
 */
export function planLint(sources: NativeSources): LintCommand[] {
  const commands: LintCommand[] = [];
  if (sources.swift.length > 0) {
    commands.push({
      tool: "swiftlint",
      args: ["lint", "--strict", "--quiet", "--config", ".swiftlint.yml", ...sources.swift],
    });
  }
  if (sources.kotlin.length > 0) {
    commands.push({ tool: "ktlint", args: [...sources.kotlin] });
    commands.push({
      tool: "detekt",
      args: ["--config", "detekt.yml", "--input", sources.kotlin.join(",")],
    });
  }
  return commands;
}

/**
 * The names of the Expo `AsyncFunction`s in a Swift source whose closure is a
 * Swift `async` body. Expo holds a module's app context strongly until such a
 * body returns and its result has been converted on the JavaScript thread, so
 * a JavaScript reload during the call kept the old context, and every module
 * in it, alive: OnDestroy never ran. A function that waits
 * takes a `Promise` instead, which holds the context weakly.
 *
 * The check fails closed. Swift infers an async closure from an `await`
 * anywhere in its own code, statement blocks included, and a closure that
 * takes a `Promise` still binds to Expo's async overload when it awaits. So
 * any `async` or `await` in the closure counts, except inside the trailing
 * closure of a `Task { }`, `Task.detached(...) { }` or `[Self.]settle(promise)
 * { }` call that begins a statement, where a function that waits does its
 * async work. Comments and string text are skipped; string interpolations are
 * code.
 */
export function swiftAsyncBodies(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/AsyncFunction\(\s*"([^"]+)"\s*\)\s*\{/g)) {
    const code = countedCode(source, match.index + match[0].length - 1);
    if (code !== null && /\b(async|await)\b/.test(code)) names.push(match[1]!);
  }
  return names;
}

/** A helper call ending the code before a `{` that may open its trailing closure. */
const AWAITING_HELPER_CALL =
  /(?:\bTask(?:\s*\.\s*detached)?\s*(?:\((?:[^()]|\([^()]*\))*\))?|(?:\bSelf\s*\.\s*)?\bsettle\s*\(\s*[A-Za-z_]\w*\s*\))\s*$/;

/** The closure header up to its `in`: `{ (promise: Promise) in`, `{ value in`. */
const CLOSURE_HEADER =
  /^\{\s*(?:\[[^\]]*\]\s*)?(?:\((?:[^()]|\([^()]*\))*\)|[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?:async\s*)?(?:throws\s*)?(?:->[^{}]*?)?\bin\b/;

/**
 * Keywords that take an expression after them, even on the next line: code
 * after one of them continues its statement.
 */
const CONTINUING_KEYWORDS: Record<string, true> = {
  as: true,
  await: true,
  case: true,
  catch: true,
  do: true,
  else: true,
  for: true,
  guard: true,
  if: true,
  in: true,
  is: true,
  let: true,
  repeat: true,
  return: true,
  switch: true,
  throw: true,
  try: true,
  var: true,
  where: true,
  while: true,
};

/**
 * Whether the `{` that follows `code` (the closure's code so far) opens the
 * trailing closure of a helper call that begins a statement: the token before
 * the call is `{`, `;`, `}`, the `in` ending the closure's own header, or,
 * across a newline, the end of a complete expression (an identifier or
 * number that is not a keyword, `)` or `]`). Anything else, a condition, an
 * operand, an assignment, a `return`, is counted.
 */
function opensHelperClosure(code: string): boolean {
  const call = AWAITING_HELPER_CALL.exec(code);
  if (!call) return false;
  const before = code.slice(0, call.index);
  const previous = before.trimEnd();
  if (/[{;}]$/.test(previous)) return true;
  const header = CLOSURE_HEADER.exec(code);
  if (header !== null && previous.length === header[0].length) return true;
  if (!before.slice(previous.length).includes("\n")) return false;
  if (/[)\]]$/.test(previous)) return true;
  const word = /\w+$/.exec(previous)?.[0];
  return word !== undefined && CONTINUING_KEYWORDS[word] !== true;
}

/**
 * The code of the closure whose `{` is at `open`, without comments, string
 * text and the closures allowed to await; null when the closure never closes.
 */
function countedCode(source: string, open: number): string | null {
  let all = ""; // all code so far, read by opensHelperClosure
  let counted = "";
  // One entry per open brace: whether its closure may await.
  const awaiting: boolean[] = [];
  let closed = false;

  const emit = (text: string) => {
    all += text;
    if (!awaiting.includes(true)) counted += text;
  };

  // Scans code from `start`; inside an interpolation (`inParens`), up to the
  // `)` that closes it. Returns the index after the code scanned.
  const scanCode = (start: number, inParens: boolean): number => {
    let parens = 0;
    let i = start;
    while (i < source.length && !closed) {
      if (source.startsWith("//", i)) {
        const end = source.indexOf("\n", i);
        i = end === -1 ? source.length : end;
        continue;
      }
      if (source.startsWith("/*", i)) {
        const end = source.indexOf("*/", i + 2);
        i = end === -1 ? source.length : end + 2;
        continue;
      }
      const quote = /^#*"/.exec(source.slice(i, i + 16));
      if (quote) {
        i = scanString(i, quote[0].length - 1);
        continue;
      }
      const char = source[i]!;
      i += 1;
      if (inParens && char === "(") parens += 1;
      if (inParens && char === ")") {
        if (parens === 0) return i;
        parens -= 1;
      }
      if (char === "{") {
        awaiting.push(awaiting.length > 0 && opensHelperClosure(all));
        emit(char);
      } else if (char === "}") {
        awaiting.pop();
        if (awaiting.length === 0) closed = true;
        else emit(char);
      } else {
        emit(char);
      }
    }
    return i;
  };

  // Skips the text of the string literal (with `hashes` #s, as in #"…"#) at
  // `start` and scans the code of its interpolations.
  const scanString = (start: number, hashes: number): number => {
    const pounds = "#".repeat(hashes);
    const multiline = source.startsWith('"""', start + hashes);
    const closer = (multiline ? '"""' : '"') + pounds;
    const interpolation = `\\${pounds}(`;
    let i = start + hashes + (multiline ? 3 : 1);
    emit(" ");
    while (i < source.length && !closed) {
      if (source.startsWith(closer, i)) return i + closer.length;
      if (source.startsWith(interpolation, i)) {
        i = scanCode(i + interpolation.length, true);
        emit(" ");
        continue;
      }
      i += hashes === 0 && source[i] === "\\" ? 2 : 1;
    }
    return i;
  };

  scanCode(open, false);
  return closed ? counted : null;
}

type Runner = (program: string, args: readonly string[]) => RunResult;

export const LANGUAGES = ["swift", "kotlin"] as const;
export type Language = (typeof LANGUAGES)[number];

/**
 * Lints the native sources, or only the given languages' (CI runs SwiftLint
 * inside a macOS job and ktlint/detekt on Linux, so verify:native-lint no
 * longer takes a slot on the single macOS runner).
 */
export function main(
  root: string,
  runner: Runner = (p, a) => run(p, a, { cwd: root, inherit: true }),
  languages: readonly Language[] = LANGUAGES,
): number {
  const found = findNativeSources(root);
  const sources: NativeSources = {
    swift: languages.includes("swift") ? found.swift : [],
    kotlin: languages.includes("kotlin") ? found.kotlin : [],
  };
  console.log(
    `Native sources under ${NATIVE_ROOTS.join("/, ")}/: ${found.swift.length} Swift, ${found.kotlin.length} Kotlin; linting ${languages.join(" and ")}.`,
  );
  if (languages.includes("swift") && found.swift.length === 0) {
    console.log("No Swift sources: SwiftLint inactive.");
  }
  if (languages.includes("kotlin") && found.kotlin.length === 0) {
    console.log("No Kotlin sources: ktlint and detekt inactive.");
  }
  let failed = false;
  for (const file of sources.swift) {
    for (const name of swiftAsyncBodies(readFileSync(path.join(root, file), "utf8"))) {
      console.error(
        `${file}: AsyncFunction("${name}") has a Swift async body; settle a Promise instead (README: Native lint).`,
      );
      failed = true;
    }
  }
  for (const command of planLint(sources)) {
    const result = runner(command.tool, command.args);
    if (result.status === 127) {
      console.error(
        `${command.tool} is not installed. Add it to the Brewfile and run 'brew bundle' (README: Native lint).`,
      );
      failed = true;
    } else if (result.status !== 0) {
      console.error(`${command.tool} reported problems (exit ${result.status}).`);
      failed = true;
    } else {
      console.log(`${command.tool}: clean.`);
    }
  }
  return failed ? 1 : 0;
}
