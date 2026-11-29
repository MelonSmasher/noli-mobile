import { memo, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { useDiffColors, useMarkdownColors, useSyntaxColors, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { CODE_SURFACE, MONO } from "../../../ui/typography";
import { CopyButton } from "../parts";
import { diffLines, type DiffLine } from "./diff";
import { codeLanguage, highlights, type CodeRun } from "./highlight";

/**
 * Above this many UTF-16 code units code is shown as plain text in chunks
 * (desktop `large-text.ts` LARGE_TEXT_CHARS): laying out and highlighting
 * megabytes at once stalls the UI thread.
 */
export const LARGE_TEXT_CHARS = 64 * 1024;
/** Most UTF-16 code units per plain-text chunk (desktop TEXT_CHUNK_CHARS). */
export const TEXT_CHUNK_CHARS = 16 * 1024;

/**
 * Splits text into chunks of at most `size` units, ending after the last
 * newline in a chunk's second half when there is one and never inside a
 * surrogate pair. A boundary depends only on the text before it, so a growing
 * output changes only its last chunk.
 */
export function textChunks(text: string, size = TEXT_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > size) {
    let end = start + size;
    const newline = text.lastIndexOf("\n", end - 1);
    if (newline >= start + size / 2) end = newline + 1;
    else if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }
  chunks.push(text.slice(start));
  return chunks;
}

export interface CodeBlockProps {
  readonly text: string;
  /** Fence or file language; unknown languages are shown plain. */
  readonly language?: string | null;
  /** Unified diff or hashline edit: each line classified and coloured. */
  readonly diff?: boolean;
  /**
   * Only settled code is highlighted (T3 `markdownCodeHighlightState`): a
   * block still streaming is shown plain until its text stops changing.
   * Diff lines are highlighted one by one and reused, so diffs always are.
   */
  readonly settled?: boolean;
  /** Shows the language and the copy and wrap controls. */
  readonly chrome?: boolean;
  readonly testID?: string;
}

function Runs({ runs }: { readonly runs: readonly CodeRun[] }) {
  const syntax = useSyntaxColors();
  return runs.map((run, index) =>
    run.token ? (
      <Text key={index} style={{ color: syntax[run.token] }}>
        {run.text}
      </Text>
    ) : (
      run.text
    ),
  );
}

const DiffRow = memo(function DiffRow({ line }: { readonly line: DiffLine }) {
  const diff = useDiffColors();
  const { colors } = useTheme();
  const look =
    line.kind === "add"
      ? { backgroundColor: diff.addBackground, borderLeftColor: diff.addRule, color: diff.addText }
      : line.kind === "remove"
        ? {
            backgroundColor: diff.delBackground,
            borderLeftColor: diff.delRule,
            color: diff.delText,
          }
        : line.kind === "hunk"
          ? { backgroundColor: diff.hunkBackground, color: diff.hunkText }
          : { color: colors.text };
  const { color, ...fill } = look;
  return (
    <View style={[styles.diffRow, fill]}>
      <Text
        style={[styles.code, { color }]}
        maxFontSizeMultiplier={MONO.maxScale}
        accessibilityLabel={
          line.kind === "add"
            ? `Added: ${line.text.slice(1)}`
            : line.kind === "remove"
              ? `Removed: ${line.text.slice(1)}`
              : undefined
        }
      >
        {line.kind === "hunk" ? line.text : <Runs runs={line.runs} />}
        {line.text === "" ? "\u200b" : null}
      </Text>
    </View>
  );
});

/**
 * A code block or diff (desktop CodeBlock.svelte): mono, on the code
 * surface, horizontally scrollable unless wrapped, with copy and wrap
 * buttons. Token colours come from the active theme's syntax roles.
 */
export function CodeBlock({
  text,
  language,
  diff = false,
  settled = true,
  chrome = true,
  testID,
}: CodeBlockProps) {
  const markdown = useMarkdownColors();
  const { colors } = useTheme();
  const [wrap, setWrap] = useState(false);
  const lang = codeLanguage(language);
  const large = !diff && text.length > LARGE_TEXT_CHARS;
  const lines = useMemo(() => (diff ? diffLines(text, lang) : null), [diff, text, lang]);
  const runs = useMemo(
    () =>
      diff || large
        ? null
        : settled && lang
          ? highlights.runs(text, lang)
          : [{ text, token: null }],
    [diff, large, settled, lang, text],
  );

  let body;
  if (lines) body = lines.map((line, index) => <DiffRow key={index} line={line} />);
  else if (large)
    body = textChunks(text).map((chunk, index) => (
      <Text
        key={index}
        style={[styles.code, styles.pad, { color: markdown.codeText }]}
        maxFontSizeMultiplier={MONO.maxScale}
      >
        {chunk}
      </Text>
    ));
  else
    body = (
      <Text
        style={[styles.code, styles.pad, { color: markdown.codeText }]}
        maxFontSizeMultiplier={MONO.maxScale}
      >
        <Runs runs={runs!} />
      </Text>
    );

  return (
    <View
      style={[
        styles.block,
        { backgroundColor: markdown.codeBackground, borderColor: colors.border },
      ]}
      testID={testID}
    >
      {chrome ? (
        <View style={styles.bar}>
          <AppText variant="micro" tone="muted" mono numberOfLines={1} style={styles.language}>
            {diff ? "diff" : (lang ?? language?.split(/\s+/)[0] ?? "")}
          </AppText>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={wrap ? "Don't wrap lines" : "Wrap lines"}
            accessibilityState={{ selected: wrap }}
            hitSlop={{ top: (TOUCH_TARGET - 24) / 2, bottom: (TOUCH_TARGET - 24) / 2 }}
            onPress={() => setWrap((value) => !value)}
            style={styles.barButton}
          >
            <AppText variant="micro" weight="semibold" tone={wrap ? "accent" : "muted"}>
              Wrap
            </AppText>
          </Touchable>
          <CopyButton text={() => text} label="Copy code" />
        </View>
      ) : null}
      {wrap ? (
        <View style={diff ? null : styles.wrapped}>{body}</View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={diff ? styles.diffContent : null}
        >
          <View>{body}</View>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingLeft: SPACE.sm,
    paddingRight: SPACE.xxs,
    minHeight: 28,
  },
  language: { flex: 1 },
  barButton: { height: 24, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  wrapped: { paddingBottom: 0 },
  code: {
    fontFamily: MONO.fontFamily,
    fontSize: CODE_SURFACE.fontSize,
    lineHeight: 18,
  },
  pad: { paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs },
  diffRow: {
    borderLeftWidth: 2,
    paddingHorizontal: SPACE.sm - 2,
  },
  diffContent: { minWidth: "100%" },
});
