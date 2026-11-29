import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import { SYNTAX_SCOPES, type SyntaxToken } from "../../../ui/theme";

/*
 * The languages `fileLanguage` (presentation tool-presentation.ts) names,
 * plus the ones agents fence most. highlight.js `common` would add ~20 more
 * grammars to the bundle for languages a phone timeline rarely shows; an
 * unregistered fence is shown unhighlighted, as desktop shows unknown ones.
 */
const LANGUAGES = {
  bash,
  c,
  cpp,
  css,
  diff,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  python,
  ruby,
  rust,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};
for (const [name, grammar] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, grammar);

/** A run of code text and the token colour it takes; plain text has none. */
export interface CodeRun {
  readonly text: string;
  readonly token: SyntaxToken | null;
}

/** The registered grammar for a fence or file language, or null for plain text. */
export function codeLanguage(language: string | null | undefined): string | null {
  const name = language?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!name || name === "plaintext" || name === "text") return null;
  return hljs.getLanguage(name) ? name : null;
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
};

/**
 * highlight.js emits balanced `<span class="hljs-…">` around escaped text and
 * nothing else; this turns that into runs without any HTML sink. A nested
 * span takes its own colour when its scope maps to one, else its parent's.
 */
function runsFromHtml(html: string): CodeRun[] {
  const runs: CodeRun[] = [];
  const stack: (SyntaxToken | null)[] = [];
  // Sub-language spans carry `language-…` instead of a scope; they inherit.
  const pattern = /<span class="([^"]*)">|<\/span>|([^<]+)/g;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    if (match[1] !== undefined) {
      const scope = /(?:^|\s)hljs-([^\s"]+)/.exec(match[1])?.[1]?.replace(/_+$/, "") ?? "";
      stack.push(SYNTAX_SCOPES[scope] ?? stack.at(-1) ?? null);
    } else if (match[2] !== undefined) {
      const text = match[2].replace(
        /&(?:amp|lt|gt|quot|#x27|#39);/g,
        (entity) => ENTITIES[entity]!,
      );
      const token = stack.at(-1) ?? null;
      const last = runs.at(-1);
      if (last && last.token === token) runs[runs.length - 1] = { text: last.text + text, token };
      else runs.push({ text, token });
    } else stack.pop();
  }
  return runs;
}

/** Highlights `code` as `language` (a registered name from `codeLanguage`). */
export function highlightRuns(code: string, language: string | null): CodeRun[] {
  if (!language) return [{ text: code, token: null }];
  try {
    return runsFromHtml(hljs.highlight(code, { language, ignoreIllegals: true }).value);
  } catch {
    return [{ text: code, token: null }];
  }
}

/** How long an unused highlight stays cached, and how many are kept. */
export const HIGHLIGHT_IDLE_MS = 5 * 60_000;
export const HIGHLIGHT_CACHE_ENTRIES = 256;

interface CacheEntry {
  readonly runs: CodeRun[];
  used: number;
}

/**
 * Highlights of settled code, keyed by language and source (T3
 * `markdownCodeHighlightState.ts` keys code, language and theme; runs here
 * carry token names, not colours, so a theme change reuses them). Entries
 * idle for `HIGHLIGHT_IDLE_MS` are dropped, and the least recently used go
 * first past `HIGHLIGHT_CACHE_ENTRIES`. A block scrolled back into view, or
 * remounted by windowing, is not highlighted again.
 */
export class HighlightCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #now: () => number;
  /** Highlights computed (cache misses), for tests and profiling. */
  computed = 0;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  get size(): number {
    return this.#entries.size;
  }

  runs(code: string, language: string | null): CodeRun[] {
    const now = this.#now();
    const key = `${language ?? ""}\u0000${code}`;
    const hit = this.#entries.get(key);
    if (hit) {
      // Re-insert so iteration order stays least recently used first.
      this.#entries.delete(key);
      this.#entries.set(key, hit);
      hit.used = now;
      return hit.runs;
    }
    this.computed++;
    const runs = highlightRuns(code, language);
    this.#entries.set(key, { runs, used: now });
    this.#prune(now);
    return runs;
  }

  #prune(now: number) {
    for (const [key, entry] of this.#entries) {
      if (this.#entries.size <= HIGHLIGHT_CACHE_ENTRIES && now - entry.used < HIGHLIGHT_IDLE_MS)
        break;
      this.#entries.delete(key);
    }
  }
}

/** The app's highlight cache, shared by every code block. */
export const highlights = new HighlightCache();
