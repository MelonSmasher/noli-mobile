import { fileLanguage } from "@melonsmasher/noli-presentation/timeline";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { codeLanguage, highlights, type CodeRun } from "../conversation/code/highlight";
import type { DiffRow } from "./model";

/*
 * Syntax highlighting for diffs: only for visible, settled
 * hunks. A hunk is highlighted per side (old: context + removed lines, new:
 * context + added lines) so strings and comments that span lines keep their
 * colour, in blocks of at most BLOCK_LINES so one huge hunk is never
 * highlighted at once. A row shows plain text until its block is done;
 * blocks are highlighted only after the rows asking for them have stopped
 * changing for SETTLE_MS (the list stopped scrolling), newest request first,
 * a few milliseconds at a time. Highlights go through the app's shared
 * highlight cache (conversation/code/highlight.ts), and runs carry token
 * names, not colours, so a theme change reuses them.
 */

export const BLOCK_LINES = 200;
export const SETTLE_MS = 120;
/** Most milliseconds of highlighting per turn of the event loop. */
export const SLICE_MS = 8;
/** Highlighted blocks kept split into lines. */
export const BLOCK_CACHE = 512;

/** Where one row's highlighted runs come from. */
export interface RowHighlight {
  readonly block: string;
  readonly line: number;
}

/** A file's rows mapped onto highlight blocks. */
export interface HighlightPlan {
  readonly language: string | null;
  readonly rows: readonly (RowHighlight | null)[];
  readonly code: ReadonlyMap<string, string>;
}

/** The grammar for a path, or null when none is registered (shown plain, as desktop does). */
export function pathLanguage(path: string): string | null {
  return codeLanguage(fileLanguage(path));
}

/** Maps every context, added and removed row onto its hunk side's block. */
export function highlightPlan(
  path: string,
  version: string,
  rows: readonly DiffRow[],
): HighlightPlan {
  const language = pathLanguage(path);
  const mapped: (RowHighlight | null)[] = new Array<RowHighlight | null>(rows.length).fill(null);
  const code = new Map<string, string>();
  if (!language) return { language, rows: mapped, code };
  const lines = new Map<string, string[]>();
  const counts = { old: 0, new: 0 };
  let hunk = -2;
  rows.forEach((row, index) => {
    if (row.hunk !== hunk) {
      hunk = row.hunk;
      counts.old = 0;
      counts.new = 0;
    }
    if (row.kind !== "ctx" && row.kind !== "add" && row.kind !== "del") return;
    const side = row.kind === "del" ? "old" : "new";
    const position = counts[side]++;
    const block = `${path}\u0000${version}\u0000${hunk}\u0000${side}\u0000${Math.floor(position / BLOCK_LINES)}`;
    let text = lines.get(block);
    if (!text) lines.set(block, (text = []));
    mapped[index] = { block, line: text.length };
    text.push(row.content);
    // Context lines appear on both sides; the old side needs them for its own context.
    if (row.kind === "ctx") {
      const oldPosition = counts.old++;
      const oldBlock = `${path}\u0000${version}\u0000${hunk}\u0000old\u0000${Math.floor(oldPosition / BLOCK_LINES)}`;
      let oldText = lines.get(oldBlock);
      if (!oldText) lines.set(oldBlock, (oldText = []));
      oldText.push(row.content);
    }
  });
  for (const [block, text] of lines) code.set(block, text.join("\n"));
  return { language, rows: mapped, code };
}

/** Splits highlighted runs at newlines: one run list per line. */
export function splitRuns(runs: readonly CodeRun[]): CodeRun[][] {
  const lines: CodeRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ text: part, token: run.token });
    });
  }
  return lines;
}

interface Request {
  readonly block: string;
  readonly code: string;
  readonly language: string;
}

/** A host timer handle (Hermes and Node differ). */
type Timer = ReturnType<typeof setTimeout>;

export class HighlightScheduler {
  readonly #done = new Map<string, readonly CodeRun[][]>();
  readonly #listeners = new Map<string, Set<() => void>>();
  #pending: Request[] = [];
  #timer: Timer | null = null;
  /** Blocks highlighted, for tests and profiling. */
  computed = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  lines(block: string): readonly CodeRun[][] | undefined {
    return this.#done.get(block);
  }

  subscribe(block: string, listener: () => void): () => void {
    let set = this.#listeners.get(block);
    if (!set) this.#listeners.set(block, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.#listeners.delete(block);
    };
  }

  /** Asks for `block` once the list settles; a request again moves it to the front. */
  request(block: string, code: string, language: string): void {
    if (this.#done.has(block)) return;
    this.#pending = this.#pending.filter((pending) => pending.block !== block);
    this.#pending.push({ block, code, language });
    clearTimeout(this.#timer ?? undefined);
    this.#timer = setTimeout(() => this.#run(), SETTLE_MS);
  }

  #run(): void {
    this.#timer = null;
    const start = this.now();
    while (this.#pending.length && this.now() - start < SLICE_MS) {
      const next = this.#pending.pop()!;
      // Rows that scrolled away no longer listen: skip their blocks.
      if (!this.#listeners.has(next.block) || this.#done.has(next.block)) continue;
      this.computed++;
      this.#done.set(next.block, splitRuns(highlights.runs(next.code, next.language)));
      if (this.#done.size > BLOCK_CACHE) this.#done.delete(this.#done.keys().next().value!);
      for (const listener of [...(this.#listeners.get(next.block) ?? [])]) listener();
    }
    if (this.#pending.length) this.#timer = setTimeout(() => this.#run(), 0);
  }
}

export const diffHighlights = new HighlightScheduler();

/** A row's highlighted runs once its block is done; null (plain text) until then. */
export function useRowRuns(
  plan: HighlightPlan | null,
  index: number,
  scheduler: HighlightScheduler = diffHighlights,
): readonly CodeRun[] | null {
  const target = plan?.rows[index] ?? null;
  const block = target?.block ?? null;
  const subscribe = useCallback(
    (listener: () => void) => (block ? scheduler.subscribe(block, listener) : () => undefined),
    [block, scheduler],
  );
  const lines = useSyncExternalStore(subscribe, () => (block ? scheduler.lines(block) : undefined));
  useEffect(() => {
    if (!block || !plan?.language || lines) return;
    scheduler.request(block, plan.code.get(block) ?? "", plan.language);
  }, [block, lines, plan, scheduler]);
  return target && lines ? (lines[target.line] ?? null) : null;
}
