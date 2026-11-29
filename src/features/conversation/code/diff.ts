import { highlightRuns, type CodeRun } from "./highlight";

export type DiffLineKind = "add" | "remove" | "hunk" | "plain";

/** One line of a proposed or recorded edit, highlighted on its own. */
export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly runs: readonly CodeRun[];
}

/**
 * Desktop CodeBlock.svelte: `+`/`-` lines are additions and removals; unified
 * hunk headers and the hashline edit verbs (PUT, CUT, REM, MV) are hunk lines.
 */
export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  if (/^(PUT |CUT |@@|REM |MV )/.test(line)) return "hunk";
  return "plain";
}

/** Highlighted diff lines kept for reuse, least recently used first. */
export const DIFF_LINE_CACHE = 4096;

/**
 * Highlighted lines by kind, language and text. A streaming edit preview
 * resends the whole diff on every update; unchanged lines come from here, so
 * an update highlights only the lines it changed (desktop keeps the previous
 * render's lines for the same reason).
 */
export class DiffLineCache {
  readonly #lines = new Map<string, DiffLine>();
  /** Lines highlighted (cache misses), for tests and profiling. */
  computed = 0;

  line(text: string, language: string | null): DiffLine {
    const kind = diffLineKind(text);
    const key = `${kind}\u0000${language ?? ""}\u0000${text}`;
    const hit = this.#lines.get(key);
    if (hit) {
      this.#lines.delete(key);
      this.#lines.set(key, hit);
      return hit;
    }
    this.computed++;
    const line = { kind, text, runs: highlightRuns(text, kind === "hunk" ? null : language) };
    this.#lines.set(key, line);
    if (this.#lines.size > DIFF_LINE_CACHE) this.#lines.delete(this.#lines.keys().next().value!);
    return line;
  }
}

export const diffLineCache = new DiffLineCache();

/** Splits `text` into classified, highlighted diff lines. */
export function diffLines(
  text: string,
  language: string | null,
  cache: DiffLineCache = diffLineCache,
): DiffLine[] {
  return text.split("\n").map((line) => cache.line(line, language));
}
