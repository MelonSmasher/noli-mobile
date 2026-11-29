import {
  contextReferenceSource,
  formatContextDelivery,
  literalAt,
  parseContextReferences,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

/*
 * Editor surface: a plain multiline TextInput for
 * the prose, and context-reference chips in a row above it. A context token is
 * a markdown link whose href carries the whole captured record (up to
 * 128 KiB, URI-encoded), so showing it inline in an editable text field would
 * bury the prose and let one stray keystroke corrupt it; the native IME and
 * caret also stay exact with no inline overlay to keep in sync. File links
 * (`[name](path)`) and `/skill:` stay inline: they are short and readable.
 *
 * The canonical draft text is still desktop's source markdown — the prose
 * followed by its chip tokens — so drafts, sends and recoveries are
 * byte-compatible with desktop. Chips a draft carried mid-text (a restored
 * desktop-shaped source) move after the prose the first time it is edited.
 */

export interface Chip {
  /** The exact token in the canonical source. */
  readonly source: string;
  readonly reference: ContextReference;
}

export interface SplitSource {
  readonly prose: string;
  readonly chips: readonly Chip[];
}

/** Separates context tokens from the prose they were written in. */
export function splitSource(source: string): SplitSource {
  const references = parseContextReferences(source);
  if (!references.length) return { prose: source, chips: [] };
  let prose = source;
  for (const item of [...references].reverse()) {
    const before = prose.slice(0, item.start);
    const after = prose.slice(item.end);
    // Drop the one space that joined the token to its neighbour.
    prose =
      before.endsWith(" ") && (after === "" || after.startsWith(" "))
        ? before.slice(0, -1) + after
        : before + after;
  }
  return {
    prose,
    chips: references.map((item) => ({ source: item.source, reference: item.reference })),
  };
}

/** The canonical source for `prose` with `chips` after it. */
export function joinSource(prose: string, chips: readonly Chip[]): string {
  if (!chips.length) return prose;
  const tokens = chips.map((chip) => chip.source).join(" ");
  if (!prose) return tokens;
  return /\s$/.test(prose) ? prose + tokens : `${prose} ${tokens}`;
}

/**
 * Adds a context reference to a draft's source (desktop `insertContext`):
 * refused when the record is invalid or over 128 KiB, while the prose ends in
 * an open code literal, or when the message would exceed the 1 MiB delivery
 * bound.
 */
export function insertReference(source: string, reference: ContextReference): string {
  const token = contextReferenceSource(reference);
  const { prose, chips } = splitSource(source);
  if (literalAt(prose, prose.length))
    throw new Error("Close the code literal before inserting context.");
  const next = joinSource(prose, [...chips, { source: token, reference }]);
  if (!parseContextReferences(next).some((item) => item.source === token))
    throw new Error("Close the code literal before inserting context.");
  // Throws "Selected context exceeds 1 MiB…" when the delivery would be too large.
  formatContextDelivery(next);
  return next;
}

/** What a chip says it holds, by reference kind. */
export const CHIP_LABEL_KIND: Record<ContextReference["kind"], string> = {
  quote: "Quote",
  terminal: "Terminal",
  review: "Review",
  thread: "Thread",
  element: "Element",
  annotation: "Annotation",
  attachment: "File",
  forge: "Forge",
  symbol: "Symbol",
  diagnostic: "Diagnostic",
  test: "Test",
  agent: "Agent",
  task: "Task",
  job: "Job",
  device: "Device",
  workspace: "Workspace",
  git: "Git",
  web: "Web",
};
