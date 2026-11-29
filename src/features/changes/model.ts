import type {
  ChangeRequest,
  FileChange,
  FileChangeKind,
  FileDiff,
  GitRemote,
  ThreadActivity,
  ThreadSummary,
  WorkspaceGitState,
  WorkspaceState,
} from "@melonsmasher/noli-contracts";
import {
  diffLineRange,
  parseDiffLines,
  type DiffLine,
} from "@melonsmasher/noli-presentation/changes";
import type { ContextReference } from "@melonsmasher/noli-presentation/composer";

/*
 * The Changes screen's pure logic, shared by the screen, the
 * header badge and the tests. Desktop references: ChangesView.svelte (list,
 * `canCommit`), DiffView.svelte (`insertHunk`, selection context) and
 * CreateReviewDialog.svelte (review destinations).
 */

/**
 * The phone's render cap for one file's diff. The server sends the whole
 * file's diff against HEAD with no truncation flag, so the phone decides what
 * it can lay out: past either bound the file shows "Too large to render on
 * phone" with its size, never a silently cut diff.
 */
export const RENDER_CAP = { bytes: 1024 * 1024, lines: 10_000 } as const;

/** Lines longer than this get no word-level emphasis (T3 `REVIEW_MAX_WORD_ALT_LINE_LENGTH`). */
export const WORD_DIFF_MAX_LINE = 1_000;

/** Desktop's one-letter kind glyphs. */
export const KIND_GLYPH: Readonly<Record<FileChangeKind, string>> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "?",
};

export const KIND_LABEL: Readonly<Record<FileChangeKind, string>> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
  untracked: "Untracked",
};

/** UTF-8 length of `text` without allocating an encoded copy. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** Lines `parseDiffLines` would produce (it drops one trailing newline). */
export function diffLineCount(text: string): number {
  if (text === "") return 0;
  let lines = 1;
  const end = text.endsWith("\n") ? text.length - 1 : text.length;
  for (
    let index = text.indexOf("\n");
    index !== -1 && index < end;
    index = text.indexOf("\n", index + 1)
  )
    lines++;
  return lines;
}

/** "1.4 MiB", "312 KiB", "900 B". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

const COUNT = new Intl.NumberFormat("en-US");
export const formatCount = (value: number): string => COUNT.format(value);

/** A character range of a line's content that changed against its pair. */
export interface WordRange {
  readonly start: number;
  readonly end: number;
}

/** One rendered line of a file's diff. */
export interface DiffRow extends DiffLine {
  /** Index in the file's rows of the hunk header this line belongs to; -1 before the first. */
  readonly hunk: number;
  /** The line without its one-character diff prefix (ctx/add/del); the whole text otherwise. */
  readonly content: string;
  /** Changed characters against the paired removed/added line, when cheap to find. */
  readonly words: readonly WordRange[] | null;
}

export type DiffBody =
  | { readonly kind: "binary" }
  | { readonly kind: "empty" }
  | { readonly kind: "overCap"; readonly bytes: number; readonly lines: number }
  | { readonly kind: "lines"; readonly rows: readonly DiffRow[] };

const PREFIXED: Readonly<Partial<Record<DiffLine["kind"], true>>> = {
  ctx: true,
  add: true,
  del: true,
};

/**
 * Common prefix and suffix of two lines: the middle of each is what changed.
 * Cheap (linear) and good for the usual edit of one token; a line rewritten
 * end to end gets no emphasis, since highlighting all of it says nothing.
 */
export function wordRanges(
  removed: string,
  added: string,
): { readonly removed: WordRange | null; readonly added: WordRange | null } {
  if (removed.length > WORD_DIFF_MAX_LINE || added.length > WORD_DIFF_MAX_LINE)
    return { removed: null, added: null };
  let prefix = 0;
  const shorter = Math.min(removed.length, added.length);
  while (prefix < shorter && removed.charCodeAt(prefix) === added.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    removed.charCodeAt(removed.length - 1 - suffix) === added.charCodeAt(added.length - 1 - suffix)
  )
    suffix++;
  // Nothing in common: the whole line changed.
  if (prefix === 0 && suffix === 0) return { removed: null, added: null };
  const range = (text: string): WordRange | null =>
    text.length - suffix > prefix ? { start: prefix, end: text.length - suffix } : null;
  return { removed: range(removed), added: range(added) };
}

/**
 * Rows for one file's diff, or why it is not shown as rows: binary, no
 * differences, or over the phone's render cap (checked before parsing, so an
 * oversized diff is never split or laid out).
 */
export function diffBody(diff: FileDiff): DiffBody {
  if (diff.binary) return { kind: "binary" };
  const lines = diffLineCount(diff.diff);
  if (lines === 0 || diff.diff.trim() === "") return { kind: "empty" };
  const bytes = utf8Length(diff.diff);
  if (bytes > RENDER_CAP.bytes || lines > RENDER_CAP.lines)
    return { kind: "overCap", bytes, lines };
  const parsed = parseDiffLines(diff.diff);
  const rows: DiffRow[] = [];
  let hunk = -1;
  for (const line of parsed) {
    if (line.kind === "hunk") hunk = rows.length;
    rows.push({
      ...line,
      hunk: line.kind === "hunk" ? rows.length : hunk,
      content: PREFIXED[line.kind] ? line.text.slice(1) : line.text,
      words: null,
    });
  }
  // Pair each run of removed lines with the added lines right after it.
  for (let index = 0; index < rows.length;) {
    if (rows[index]!.kind !== "del") {
      index++;
      continue;
    }
    const delStart = index;
    while (index < rows.length && rows[index]!.kind === "del") index++;
    const addStart = index;
    while (index < rows.length && rows[index]!.kind === "add") index++;
    const pairs = Math.min(addStart - delStart, index - addStart);
    for (let pair = 0; pair < pairs; pair++) {
      const removed = rows[delStart + pair]!;
      const added = rows[addStart + pair]!;
      const ranges = wordRanges(removed.content, added.content);
      if (ranges.removed) rows[delStart + pair] = { ...removed, words: [ranges.removed] };
      if (ranges.added) rows[addStart + pair] = { ...added, words: [ranges.added] };
    }
  }
  return { kind: "lines", rows };
}

/** Where a captured hunk or selection came from. */
export interface Provenance {
  readonly machineId: string;
  readonly threadId: string;
  readonly path: string;
}

/** The rows of the hunk whose header is at `start`: up to the next hunk or file header. */
export function hunkRows(rows: readonly DiffRow[], start: number): readonly DiffRow[] {
  let end = start + 1;
  while (end < rows.length && rows[end]!.kind !== "hunk" && !rows[end]!.text.startsWith("diff "))
    end++;
  return rows.slice(start, end);
}

/**
 * A hunk as a review context chip (desktop DiffView `insertHunk`): its header
 * and lines, labelled with the file, with the file's line range.
 */
export function hunkReference(
  rows: readonly DiffRow[],
  start: number,
  from: Provenance,
  now: number,
): ContextReference {
  const hunk = hunkRows(rows, start);
  return {
    version: 1,
    kind: "review",
    label: `Diff · ${from.path}`,
    mode: "captured",
    capturedAt: now,
    source: { ...from, ...diffLineRange([...hunk]) },
    text: `File: ${from.path}\n${hunk.map((line) => line.text).join("\n")}`,
  };
}

/**
 * Selected lines (inclusive, in either order) as a review chip (desktop
 * SelectionContext): only the selected text, with its line range.
 */
export function selectionReference(
  rows: readonly DiffRow[],
  first: number,
  last: number,
  from: Provenance,
  now: number,
): ContextReference {
  const selected = rows.slice(Math.min(first, last), Math.max(first, last) + 1);
  return {
    version: 1,
    kind: "review",
    label: `Review · ${from.path}`,
    mode: "captured",
    capturedAt: now,
    source: { ...from, ...diffLineRange([...selected]) },
    text: selected.map((line) => line.text).join("\n"),
  };
}

/** Totals across files. */
export function totals(files: readonly FileChange[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

/**
 * The header badge (README badge parity): one per changed file including
 * untracked, `0` for a clean Git workspace, `—` before the first state, and
 * nothing for a folder that is not a Git repository.
 */
export function badgeLabel(workspace: WorkspaceState | null): number | string | undefined {
  if (!workspace) return "—";
  if (workspace.git && !workspace.git.is_git) return undefined;
  return workspace.changes.length || "0";
}

/** The latest of two observations of local Git, by when each was read. */
export function latestGit(
  a: WorkspaceGitState | null | undefined,
  b: WorkspaceGitState | null | undefined,
): WorkspaceGitState | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.checked_ms > a.checked_ms ? b : a;
}

/** Thread activities during which the agent may still be writing files (desktop `canCommit`). */
const BUSY: Readonly<Partial<Record<ThreadActivity, true>>> = {
  running: true,
  waiting: true,
  starting: true,
  needs_input: true,
  settling: true,
};

export interface GateInput {
  readonly online: boolean;
  readonly thread: ThreadSummary | null;
  readonly workspace: WorkspaceState | null;
  readonly git: WorkspaceGitState | null;
  /** A commit, push or review request is already running for this thread. */
  readonly busy: boolean;
}

/** Why a mutation is unavailable, or null when it may be offered. */
export type Gate = string | null;

function common({ online, thread, busy }: GateInput, machine: string): Gate {
  if (!online) return `${machine} is offline.`;
  if (!thread) return "The thread hasn't loaded yet.";
  if (thread.state === "archived") return "Archived threads are read-only.";
  if (busy) return "Another Git action is running.";
  return null;
}

const isGit = (input: GateInput): boolean =>
  input.git?.is_git ?? input.workspace?.git?.is_git ?? !!input.thread?.git;

/** Desktop ChangesView `canCommit`, with the reason when it is false. */
export function commitGate(input: GateInput, machine: string): Gate {
  const base = common(input, machine);
  if (base) return base;
  if (!isGit(input)) return "This workspace is not a Git repository.";
  if (!input.workspace?.changes.length) return "There are no changes to commit.";
  if (BUSY[input.thread!.activity]) return "Wait for the agent to finish its turn.";
  return null;
}

/** What a push would do, read from the observed Git state. */
export interface PushPlan {
  readonly branch: string;
  readonly remote: GitRemote;
  /** `origin/feature`, or null when the branch is not published yet. */
  readonly upstream: string | null;
  readonly ahead: number;
}

/** The remote a push goes to: the upstream's, else the only one; null when it must be chosen. */
export function pushRemote(git: WorkspaceGitState): GitRemote | null {
  const upstreamRemote = git.upstream?.split("/")[0];
  if (upstreamRemote) return git.remotes.find((remote) => remote.name === upstreamRemote) ?? null;
  return git.remotes.length === 1 ? git.remotes[0]! : null;
}

export function pushGate(input: GateInput, machine: string): Gate {
  const base = common(input, machine);
  if (base) return base;
  const git = input.git;
  if (!git?.is_git) return "This workspace is not a Git repository.";
  if (!git.has_commits) return "There are no commits to push.";
  if (!git.branch) return "HEAD is detached; switch to a branch on the machine first.";
  if (!git.remotes.length) return "This repository has no remotes.";
  // `ahead` counts against the upstream; it says nothing when the push goes elsewhere.
  const destination = `${pushRemote(git)?.name ?? ""}/${git.branch}`;
  if (git.upstream === destination && git.ahead === 0)
    return `${git.branch} is up to date with ${git.upstream}.`;
  return null;
}

export function pushPlan(git: WorkspaceGitState, remote: GitRemote): PushPlan {
  return { branch: git.branch!, remote, upstream: git.upstream ?? null, ahead: git.ahead };
}

export function reviewGate(input: GateInput, machine: string): Gate {
  const base = common(input, machine);
  if (base) return base;
  if (!isGit(input)) return "This workspace is not a Git repository.";
  return null;
}

/** "MR !15" or "PR #15". */
export function reviewReference(change: Pick<ChangeRequest, "forge" | "number">): string {
  return change.forge === "gitlab" ? `MR !${change.number}` : `PR #${change.number}`;
}

/** A linked review's identity on the thread: its host, repository and number. */
export function reviewKey(change: Pick<ChangeRequest, "host" | "repository" | "number">): string {
  return `${change.host}/${change.repository}/${change.number}`;
}

/** Path display: directory dimmed, file name kept whole. */
export function splitPath(path: string): { readonly directory: string; readonly name: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { directory: "", name: path }
    : { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/**
 * Viewed marks (T3 ReviewSheet): kept per file with what the file looked
 * like when marked, so a file that changes again is unviewed. The diff's
 * digest is used once it is loaded; before that the kind and counts stand in.
 */
export interface ViewedMark {
  readonly stat: string;
  readonly digest: string | null;
  /** For a mark made before its diff loaded: the workspace `content_id` it was made on. */
  readonly contentId?: string | null;
}

export const fileStat = (file: FileChange): string =>
  `${file.kind}:${file.additions}:${file.deletions}`;

/** FNV-1a over the diff text: a cheap fingerprint, not a security boundary. */
export function diffDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length.toString(36)}.${(hash >>> 0).toString(36)}`;
}

export function isViewed(
  mark: ViewedMark | undefined,
  file: FileChange,
  loadedDigest: string | null,
): boolean {
  if (!mark || mark.stat !== fileStat(file)) return false;
  return !mark.digest || !loadedDigest || mark.digest === loadedDigest;
}
