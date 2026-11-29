import type { MobileColors } from "./roles";
import type { TerminalPalette } from "./terminal";
import { makeStyles, useTheme } from "./ThemeProvider";

/** The five colours code is highlighted with (desktop CodeBlock.svelte). */
export type SyntaxToken = "keyword" | "string" | "number" | "comment" | "title";

/**
 * highlight.js scopes onto the five tokens, as desktop maps them. A Shiki
 * highlighter maps its scopes onto the same tokens.
 */
export const SYNTAX_SCOPES: Readonly<Record<string, SyntaxToken>> = {
  keyword: "keyword",
  "selector-tag": "keyword",
  literal: "keyword",
  string: "string",
  attr: "string",
  addition: "string",
  number: "number",
  type: "number",
  built_in: "number",
  comment: "comment",
  meta: "comment",
  title: "title",
  section: "title",
};

/**
 * Token colours from the contrast-safe text roles: keyword accent, string ok,
 * number warn, comment muted, title info. Code sits on `codeBackground`, one
 * of the surfaces those roles are readable on.
 */
export const useSyntaxColors = makeStyles((colors): Readonly<Record<SyntaxToken, string>> => ({
  keyword: colors.accentText,
  string: colors.okText,
  number: colors.warnText,
  comment: colors.muted,
  title: colors.infoText,
}));

export interface MarkdownColors {
  readonly text: string;
  readonly link: string;
  readonly codeText: string;
  /** Inline code and code blocks: palette --panel-raised. */
  readonly codeBackground: string;
  readonly quoteText: string;
  /** Blockquote rule: palette --border-strong. */
  readonly quoteRule: string;
}

export const useMarkdownColors = makeStyles((colors: MobileColors): MarkdownColors => ({
  text: colors.text,
  link: colors.accentText,
  codeText: colors.text,
  codeBackground: colors.codeBackground,
  quoteText: colors.text2,
  quoteRule: colors.borderStrong,
}));

export interface DiffColors {
  readonly addBackground: string;
  readonly addText: string;
  readonly addRule: string;
  readonly delBackground: string;
  readonly delText: string;
  readonly delRule: string;
  readonly hunkBackground: string;
  readonly hunkText: string;
}

/** Diff rows from the palette's --diff-* tokens (the Changes screen renders them). */
export const useDiffColors = makeStyles((colors: MobileColors): DiffColors => ({
  addBackground: colors.diffAdd,
  addText: colors.diffAddText,
  addRule: colors.ok,
  delBackground: colors.diffDel,
  delText: colors.diffDelText,
  delRule: colors.bad,
  hunkBackground: colors.diffHunk,
  hunkText: colors.diffHunkText,
}));

export function useTerminalColors(): TerminalPalette {
  return useTheme().terminal;
}
