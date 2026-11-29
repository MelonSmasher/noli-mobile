import type { FileChange } from "@melonsmasher/noli-contracts";
import { memo, useCallback, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { useDiffColors, useSyntaxColors, useTheme, type SyntaxToken } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { CODE_SURFACE, MONO } from "../../ui/typography";
import type { CodeRun } from "../conversation/code/highlight";
import type { Store } from "./feed";
import { useRowRuns, type HighlightPlan } from "./highlight";
import { KIND_GLYPH, KIND_LABEL, splitPath, type DiffRow, type WordRange } from "./model";

/*
 * Rows of the Changes list. Diff text is inert: plain Text
 * runs with no link detection, no HTML and nothing that executes; tapping a
 * line only selects it.
 */

/** Lines selected in one file, inclusive, in the order they were tapped. */
export interface LineSelection {
  readonly path: string;
  readonly first: number;
  readonly last: number;
  /** The diff the lines belong to; a replaced diff clears the selection. */
  readonly digest: string;
}

export const CODE_LINE_HEIGHT = 18;

/** A run of a line's content, coloured by syntax and emphasised where it changed. */
interface Segment {
  readonly text: string;
  readonly token: SyntaxToken | null;
  readonly emphasis: boolean;
}

/** Splits syntax runs at word-range edges so changed characters can be emphasised. */
export function paint(
  content: string,
  runs: readonly CodeRun[] | null,
  words: readonly WordRange[] | null,
): Segment[] {
  const source: readonly CodeRun[] = runs ?? [{ text: content, token: null }];
  if (!words?.length) return source.map((run) => ({ ...run, emphasis: false }));
  const segments: Segment[] = [];
  let offset = 0;
  for (const run of source) {
    let start = 0;
    while (start < run.text.length) {
      const at = offset + start;
      const inside = words.find((range) => at >= range.start && at < range.end);
      const edge = inside
        ? inside.end
        : Math.min(...words.map((range) => (range.start > at ? range.start : Infinity)));
      const length = Math.min(run.text.length - start, edge - at);
      segments.push({
        text: run.text.slice(start, start + length),
        token: run.token,
        emphasis: !!inside,
      });
      start += length;
    }
    offset += run.text.length;
  }
  return segments;
}

export interface FileHeaderProps {
  readonly file: FileChange;
  readonly expanded: boolean;
  readonly viewed: boolean;
  readonly onToggle: () => void;
  readonly onViewed: () => void;
}

/** Sticky per-file header: kind, path, counts, viewed mark; tapping it folds the file. */
export const FileHeader = memo(function FileHeader({
  file,
  expanded,
  viewed,
  onToggle,
  onViewed,
}: FileHeaderProps) {
  const { colors } = useTheme();
  const { directory, name } = splitPath(file.path);
  const kindColor =
    file.kind === "deleted"
      ? colors.badText
      : file.kind === "added" || file.kind === "untracked"
        ? colors.okText
        : colors.warnText;
  return (
    <View
      style={[styles.fileHeader, { backgroundColor: colors.screen, borderColor: colors.separator }]}
      testID={`changes.file.${file.path}`}
    >
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={`${KIND_LABEL[file.kind]} ${file.path}, ${file.additions} added, ${file.deletions} removed, ${expanded ? "expanded" : "collapsed"}`}
        onPress={onToggle}
        style={styles.fileMain}
        testID={`changes.file.${file.path}.toggle`}
      >
        <Icon name={expanded ? "chevronDown" : "chevronRight"} color={colors.muted} size={12} />
        <Text style={[styles.kind, { color: kindColor }]}>{KIND_GLYPH[file.kind]}</Text>
        <Text style={[styles.path, { color: colors.text }]} numberOfLines={1} ellipsizeMode="head">
          <Text style={{ color: colors.muted }}>{directory}</Text>
          {name}
        </Text>
        <Text style={styles.counts}>
          {file.additions > 0 ? (
            <Text style={{ color: colors.okText }}>+{file.additions} </Text>
          ) : null}
          {file.deletions > 0 ? (
            <Text style={{ color: colors.badText }}>−{file.deletions}</Text>
          ) : null}
        </Text>
      </Touchable>
      <Touchable
        accessibilityRole="checkbox"
        accessibilityLabel={`Viewed ${file.path}`}
        accessibilityState={{ checked: viewed }}
        onPress={onViewed}
        style={styles.viewed}
        testID={`changes.file.${file.path}.viewed`}
      >
        <Icon
          name={viewed ? "viewed" : "unviewed"}
          color={viewed ? colors.okText : colors.muted}
          size={18}
        />
      </Touchable>
    </View>
  );
});

export interface HunkRowProps {
  readonly path: string;
  readonly row: DiffRow;
  readonly index: number;
  readonly onInsert: (path: string, index: number) => void;
  readonly canInsert: boolean;
}

/** A hunk header with its gutter action: add the hunk to the message. */
export const HunkRow = memo(function HunkRow({
  path,
  row,
  index,
  onInsert,
  canInsert,
}: HunkRowProps) {
  const diff = useDiffColors();
  const { colors } = useTheme();
  return (
    <View style={[styles.hunk, { backgroundColor: diff.hunkBackground }]}>
      <Text
        style={[styles.code, styles.hunkText, { color: diff.hunkText }]}
        maxFontSizeMultiplier={MONO.maxScale}
      >
        {row.text}
      </Text>
      {canInsert ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={`Add this hunk of ${path} to the message`}
          onPress={() => onInsert(path, index)}
          style={styles.hunkAction}
          testID={`changes.hunk.${path}.${index}`}
        >
          <Icon name="addToMessage" color={colors.accentText} size={16} />
        </Touchable>
      ) : null}
    </View>
  );
});

export interface LineRowProps {
  readonly path: string;
  readonly row: DiffRow;
  readonly index: number;
  readonly digits: number;
  readonly plan: HighlightPlan | null;
  readonly selection: Store<LineSelection | null>;
  readonly onTap: (path: string, index: number) => void;
}

function useSelected(selection: Store<LineSelection | null>, path: string, index: number): boolean {
  const subscribe = useCallback(
    (listener: () => void) => selection.subscribe(listener),
    [selection],
  );
  return useSyncExternalStore(subscribe, () => {
    const current = selection.get();
    if (!current || current.path !== path) return false;
    return (
      index >= Math.min(current.first, current.last) &&
      index <= Math.max(current.first, current.last)
    );
  });
}

/** One diff line: old and new line numbers, the change tint, syntax colour and changed-word emphasis. */
export const LineRow = memo(function LineRow({
  path,
  row,
  index,
  digits,
  plan,
  selection,
  onTap,
}: LineRowProps) {
  const diff = useDiffColors();
  const syntax = useSyntaxColors();
  const { colors } = useTheme();
  const runs = useRowRuns(plan, index);
  const selected = useSelected(selection, path, index);
  const added = row.kind === "add";
  const removed = row.kind === "del";
  const tint = added ? diff.addBackground : removed ? diff.delBackground : undefined;
  // Changed words sit on the stronger status tint, over the row's diff tint.
  const emphasis = added ? colors.okSoft : colors.badSoft;
  const segments = paint(row.content, runs, row.words);
  const number = (value: number | undefined) =>
    (value === undefined ? "" : String(value)).padStart(digits, " ");
  return (
    <Touchable
      accessibilityLabel={`${added ? "Added" : removed ? "Removed" : row.kind === "meta" ? "Note" : "Unchanged"} ${
        row.newLine ?? row.oldLine ?? ""
      }: ${row.content}`}
      accessibilityState={{ selected }}
      onPress={() => onTap(path, index)}
      style={[
        styles.line,
        tint ? { backgroundColor: tint } : null,
        selected ? { backgroundColor: colors.accentSoft } : null,
      ]}
      testID={`changes.line.${path}.${index}`}
    >
      <Text
        style={[styles.code, styles.gutter, { color: colors.muted }]}
        maxFontSizeMultiplier={MONO.maxScale}
      >
        {`${number(row.oldLine)} ${number(row.newLine)}`}
      </Text>
      <View
        style={[
          styles.rule,
          added
            ? { backgroundColor: diff.addRule }
            : removed
              ? { backgroundColor: diff.delRule }
              : null,
        ]}
      />
      <Text
        style={[
          styles.code,
          styles.content,
          { color: added ? diff.addText : removed ? diff.delText : colors.text },
        ]}
        maxFontSizeMultiplier={MONO.maxScale}
      >
        {row.kind === "meta"
          ? row.text
          : segments.map((segment, at) => (
              <Text
                key={at}
                style={[
                  segment.token ? { color: syntax[segment.token] } : null,
                  segment.emphasis ? { backgroundColor: emphasis, fontWeight: "700" } : null,
                ]}
              >
                {segment.text}
              </Text>
            ))}
        {row.content === "" ? "\u200b" : null}
      </Text>
    </Touchable>
  );
});

export interface NoticeRowProps {
  readonly path: string;
  readonly title: string;
  readonly detail?: string | null;
  readonly onRetry?: () => void;
}

/** In place of a file's lines: loading, binary, too large, no differences, or a failed load. */
export const NoticeRow = memo(function NoticeRow({ path, title, detail, onRetry }: NoticeRowProps) {
  return (
    <View style={styles.notice} testID={`changes.notice.${path}`}>
      <AppText variant="footnote" tone="muted">
        {title}
      </AppText>
      {detail ? (
        <AppText variant="caption" tone="muted">
          {detail}
        </AppText>
      ) : null}
      {onRetry ? (
        <Button label="Retry" tone="neutral" onPress={onRetry} testID={`changes.retry.${path}`} />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fileHeader: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fileMain: {
    flex: 1,
    minHeight: TOUCH_TARGET,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingLeft: SPACE.md,
  },
  kind: {
    fontFamily: MONO.fontFamily,
    fontSize: CODE_SURFACE.fontSize,
    fontWeight: "700",
    width: 12,
  },
  path: { flex: 1, fontFamily: MONO.fontFamily, fontSize: CODE_SURFACE.fontSize },
  counts: { fontFamily: MONO.fontFamily, fontSize: CODE_SURFACE.fontSize },
  viewed: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  code: {
    fontFamily: MONO.fontFamily,
    fontSize: CODE_SURFACE.fontSize,
    lineHeight: CODE_LINE_HEIGHT,
  },
  hunk: { flexDirection: "row", alignItems: "center", minHeight: 32, paddingLeft: SPACE.md },
  hunkText: { flex: 1 },
  hunkAction: { width: TOUCH_TARGET, height: 32, alignItems: "center", justifyContent: "center" },
  line: { flexDirection: "row", alignItems: "flex-start", paddingRight: SPACE.sm },
  gutter: { paddingLeft: SPACE.xs, paddingRight: SPACE.xxs },
  rule: { width: 2, alignSelf: "stretch", marginRight: SPACE.xs },
  content: { flex: 1 },
  notice: {
    gap: SPACE.xxs,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    alignItems: "flex-start",
  },
});
