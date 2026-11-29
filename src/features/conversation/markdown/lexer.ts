import { Marked, type Token } from "marked";

/*
 * Desktop markdown.ts lexes with marked (GFM, no soft-break newlines) and
 * sanitizes the HTML it renders. The phone never renders HTML: it walks the
 * same token tree into native views (Markdown.tsx), so raw HTML in agent
 * output stays inert text and nothing reaches a web view or script engine.
 */
const marked = new Marked({ gfm: true, breaks: false, async: false });

/** Lexed sources kept for reuse, least recently used first. */
const CACHE_ENTRIES = 256;
const cache = new Map<string, readonly Token[]>();

/**
 * Top-level tokens of `source`. Settled text is lexed once while it stays in
 * the cache; `cache: false` (a streaming tail, different on every delta)
 * lexes without displacing settled entries.
 */
export function lexMarkdown(source: string, options: { cache?: boolean } = {}): readonly Token[] {
  if (options.cache === false) return marked.lexer(source);
  const hit = cache.get(source);
  if (hit) {
    cache.delete(source);
    cache.set(source, hit);
    return hit;
  }
  const tokens = marked.lexer(source);
  cache.set(source, tokens);
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  return tokens;
}

/**
 * Splits streaming Markdown into the blocks that are complete and the tail
 * still growing: the cut is just after the last blank line outside a code
 * fence, so an open fence stays whole in the tail. The complete part changes
 * only when a block ends, so it is lexed and rendered once per block instead
 * of on every delta; only the tail is lexed again. Concatenated, the parts
 * are the source exactly.
 */
export function splitStreaming(source: string): {
  readonly settled: string;
  readonly tail: string;
} {
  let cut = 0;
  let open = false;
  const pattern = /^(?:```|~~~)|\n\n/gm;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (match[0] !== "\n\n") open = !open;
    else if (!open) cut = match.index + 2;
  }
  return { settled: source.slice(0, cut), tail: source.slice(cut) };
}

/** Plain text of inline tokens, for accessibility labels and previews. */
export function inlineText(tokens: readonly Token[] | undefined): string {
  if (!tokens) return "";
  return tokens
    .map((token) => {
      if ("tokens" in token && token.tokens) return inlineText(token.tokens);
      if (token.type === "br") return "\n";
      if (token.type === "html") return "";
      return "text" in token ? String(token.text) : "";
    })
    .join("");
}
