import type { FileChange, FileDiff } from "@melonsmasher/noli-contracts";

import type { DiffEntry } from "./feed";
import { highlightPlan, type HighlightPlan } from "./highlight";
import {
  diffBody,
  formatBytes,
  formatCount,
  isViewed,
  RENDER_CAP,
  type DiffBody,
  type DiffRow,
  type ViewedMark,
} from "./model";

/** How the Changes list is virtualized; the stress screen uses the same. */
export const LIST_TUNING = { estimatedItemSize: 20, recycleItems: true } as const;

/** One row of the Changes list: a file's sticky header, then its hunks and lines or a notice. */
export type ListItem =
  | {
      readonly type: "file";
      readonly key: string;
      readonly file: FileChange;
      readonly viewed: boolean;
      readonly expanded: boolean;
    }
  | {
      readonly type: "hunk";
      readonly key: string;
      readonly path: string;
      readonly index: number;
      readonly row: DiffRow;
    }
  | {
      readonly type: "line";
      readonly key: string;
      readonly path: string;
      readonly index: number;
      readonly row: DiffRow;
      readonly digits: number;
      readonly plan: HighlightPlan | null;
    }
  | {
      readonly type: "notice";
      readonly key: string;
      readonly path: string;
      readonly title: string;
      readonly detail: string | null;
      readonly retry: boolean;
    };

/** A loaded diff prepared for rendering, once per diff received. */
export interface FileRender {
  readonly body: DiffBody;
  readonly plan: HighlightPlan | null;
  /** Width of the widest line number. */
  readonly digits: number;
}

const renders = new WeakMap<FileDiff, FileRender>();

export function fileRender(diff: FileDiff, version: string): FileRender {
  const cached = renders.get(diff);
  if (cached) return cached;
  const body = diffBody(diff);
  let digits = 1;
  let plan: HighlightPlan | null = null;
  if (body.kind === "lines") {
    let widest = 0;
    for (const row of body.rows) widest = Math.max(widest, row.oldLine ?? 0, row.newLine ?? 0);
    digits = String(widest).length;
    plan = highlightPlan(diff.path, version, body.rows);
  }
  const render = { body, plan, digits };
  renders.set(diff, render);
  return render;
}

export interface ListInput {
  readonly files: readonly FileChange[];
  readonly diffs: ReadonlyMap<string, DiffEntry>;
  readonly viewed: Readonly<Record<string, ViewedMark>>;
  /** Files the user folded or unfolded; the rest follow their viewed mark (viewed files fold). */
  readonly expanded: Readonly<Record<string, boolean>>;
}

export interface ListModel {
  readonly items: readonly ListItem[];
  /** Indices of file headers, for sticky headers and the file jump. */
  readonly sticky: readonly number[];
  readonly headerIndex: ReadonlyMap<string, number>;
}

export function loadedDigest(entry: DiffEntry | undefined): string | null {
  if (entry?.state === "loaded") return entry.digest;
  if (entry?.state === "loading") return entry.previous?.digest ?? null;
  return null;
}

export function listModel({ files, diffs, viewed, expanded }: ListInput): ListModel {
  const items: ListItem[] = [];
  const sticky: number[] = [];
  const headerIndex = new Map<string, number>();
  for (const file of files) {
    const entry = diffs.get(file.path);
    const seen = isViewed(viewed[file.path], file, loadedDigest(entry));
    const open = expanded[file.path] ?? !seen;
    headerIndex.set(file.path, items.length);
    sticky.push(items.length);
    items.push({ type: "file", key: `f:${file.path}`, file, viewed: seen, expanded: open });
    if (!open) continue;
    const notice = (title: string, detail: string | null = null, retry = false) =>
      items.push({ type: "notice", key: `n:${file.path}`, path: file.path, title, detail, retry });
    // While a newer version loads, the previous one stays on screen.
    const loaded =
      entry?.state === "loaded" ? entry : entry?.state === "loading" ? entry.previous : null;
    if (!loaded) {
      if (entry?.state === "error") notice("Couldn't load this diff", entry.message, true);
      else notice("Loading diff…");
      continue;
    }
    if (loaded.overCap) {
      notice(
        "Too large to render on phone",
        `${formatBytes(loaded.overCap.bytes)} · ${formatCount(loaded.overCap.lines)} lines (the phone shows up to ${formatBytes(RENDER_CAP.bytes)} or ${formatCount(RENDER_CAP.lines)} lines).`,
      );
      continue;
    }
    const { body, plan, digits } = fileRender(loaded.diff, entry!.version);
    if (body.kind === "binary") notice("Binary file changed");
    else if (body.kind === "empty")
      notice("No text differences", "Only the file's mode or metadata changed.");
    else if (body.kind === "overCap")
      notice(
        "Too large to render on phone",
        `${formatBytes(body.bytes)} · ${formatCount(body.lines)} lines (the phone shows up to ${formatBytes(RENDER_CAP.bytes)} or ${formatCount(RENDER_CAP.lines)} lines).`,
      );
    else
      body.rows.forEach((row, index) =>
        items.push(
          row.kind === "hunk"
            ? { type: "hunk", key: `h:${file.path}:${index}`, path: file.path, index, row }
            : {
                type: "line",
                key: `l:${file.path}:${index}`,
                path: file.path,
                index,
                row,
                digits,
                plan,
              },
        ),
      );
  }
  return { items, sticky, headerIndex };
}
