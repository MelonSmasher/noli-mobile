/*
 * The provisional span: dictation writes its transcript into
 * the draft's prose at the caret, as one span it owns. Each partial result
 * replaces the span, the final result replaces it once more, and cancel
 * removes it. Ownership is proven, never guessed: dictation writes only while
 * the prose is exactly what it last wrote. Any other change (typing, an IME
 * composition, a reference inserted elsewhere) lets go of the span for good,
 * as desktop's `applySpeech` does once the draft is edited, because text
 * snapshots cannot tell an edit beside the span from one inside it ("one" →
 * "one one" → "one " is either). Text outside the span is never changed.
 */

/** The span as last written: `text` sits at `start` of `written`. */
export interface Span {
  /** The whole prose after the last write (or when dictation started). */
  readonly written: string;
  readonly start: number;
  /** The span's text, separators included (empty before the first result). */
  readonly text: string;
}

/** A span at `caret` in `prose`, holding nothing yet. */
export function openSpan(prose: string, caret: number): Span {
  const start = Math.max(0, Math.min(caret, prose.length));
  return { written: prose, start, text: "" };
}

/** Where the span is in `current`: only while `current` is exactly what dictation last wrote. */
export function locateSpan(span: Span, current: string): number | null {
  return current === span.written ? span.start : null;
}

const PUNCTUATION_START = /^[.,!?;:)\]}]/;

/**
 * The span's text for `transcript` between `before` and `after`: a space
 * where it would otherwise run into a word on either side (desktop
 * `applySpeech`), nothing for an empty transcript.
 */
export function spanText(transcript: string, before: string, after: string): string {
  const words = transcript.trim();
  if (!words) return "";
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) && !PUNCTUATION_START.test(after) ? " " : "";
  return lead + words + trail;
}

export interface SpanWrite {
  readonly prose: string;
  readonly span: Span;
  /** Where the caret goes: the end of the span. */
  readonly caret: number;
}

/**
 * Replaces the span in `current` with `transcript`. Null when the span is
 * gone (nothing to write) or the text would not change.
 */
export function writeSpan(span: Span, current: string, transcript: string): SpanWrite | null {
  const start = locateSpan(span, current);
  if (start === null) return null;
  const before = current.slice(0, start);
  const after = current.slice(start + span.text.length);
  const text = spanText(transcript, before, after);
  const prose = before + text + after;
  if (prose === current) return null;
  return { prose, span: { written: prose, start, text }, caret: start + text.length };
}

/** `current` without the span (cancel), or null when it is gone or empty. */
export function removeSpan(span: Span, current: string): string | null {
  if (!span.text) return null;
  const start = locateSpan(span, current);
  if (start === null) return null;
  return current.slice(0, start) + current.slice(start + span.text.length);
}
