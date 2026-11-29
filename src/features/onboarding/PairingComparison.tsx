import { comparisonEmoji, type ComparisonEmoji } from "@melonsmasher/noli-presentation/pairing";
import { useMemo, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { useWindowLayout } from "../../ui/layout";
import { RADII, SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { makeStyles } from "../../ui/theme";
import { TYPE_SCALE } from "../../ui/typography";

/** How the user compares: the 11 emoji, or the hex code older desktops show. */
export type ComparisonView = "emoji" | "code";

/** The emoji for `code`, or null when it is malformed: never anything comparable. */
export function comparisonOf(code: string): readonly ComparisonEmoji[] | null {
  try {
    return comparisonEmoji(code);
  } catch {
    return null;
  }
}

/**
 * The narrowest cell that keeps a name readable: the longest names ("Strawberry",
 * "Headphones") wrap at most once at caption size. Scaled by Dynamic Type so a
 * larger text size gets fewer, wider cells instead of clipped names.
 */
const MIN_CELL = 48;

/**
 * Row lengths for 11 cells: one row when it fits (a tablet), else two balanced
 * rows of 6 + 5, else three of 4 + 4 + 3 at accessibility text sizes. Never a
 * lopsided 8 + 3. `width` is the grid's own width, null before it is measured.
 */
export function comparisonRows(width: number | null, fontScale: number): readonly number[] {
  const cell = MIN_CELL * Math.min(Math.max(fontScale, 1), TYPE_SCALE.caption.maxScale);
  if (width === null) return [6, 5];
  if (width >= 11 * cell) return [11];
  return width >= 6 * cell ? [6, 5] : [4, 4, 3];
}

/** What VoiceOver and TalkBack read for the grid: every name, in order. */
export function comparisonLabel(emoji: readonly ComparisonEmoji[]): string {
  return `Comparison emoji, in order: ${emoji.map((item) => item.name).join(", ")}`;
}

function EmojiGrid({ emoji }: { emoji: readonly ComparisonEmoji[] }) {
  const styles = useStyles();
  const { fontScale } = useWindowLayout();
  const [width, setWidth] = useState<number | null>(null);
  const rows = comparisonRows(width, fontScale);
  const columns = rows[0]!;
  // Every row but the last is `columns` long, so row r starts at r × columns.
  const cells = rows.map((length, row) =>
    emoji
      .slice(row * columns, row * columns + length)
      .map((item, offset) => ({ item, position: row * columns + offset })),
  );
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={comparisonLabel(emoji)}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.grid}
      testID="pair.emoji"
    >
      {cells.map((row, index) => (
        <View key={index} style={styles.row} testID={`pair.emoji.row.${index}`}>
          {row.map(({ item, position }) => (
            // Every cell is 1/columns wide, so the shorter row's cells match and centre.
            <View
              key={position}
              style={[styles.cell, { width: `${100 / columns}%` }]}
              testID={`pair.emoji.${position}`}
            >
              {/* The name carries the meaning; the glyph is decoration to a screen reader. */}
              <AppText
                style={styles.glyph}
                maxFontSizeMultiplier={1.3}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                testID={`pair.emoji.${position}.glyph`}
              >
                {item.emoji}
              </AppText>
              <AppText variant="caption" style={styles.name} testID={`pair.emoji.${position}.name`}>
                {item.name}
              </AppText>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * The comparison for one pairing (desktop PairingComparison.svelte): the 11
 * Matrix SAS emoji of the helper's code, each named underneath so it still
 * works without a colour emoji font, or the code itself for desktops that show
 * only the code. A malformed code shows an alert and nothing to compare; the
 * caller hides its confirm control when `comparisonOf` returns null.
 */
export function PairingComparison({
  code,
  view,
  onViewChange,
  footer,
}: {
  code: string;
  view: ComparisonView;
  onViewChange: (view: ComparisonView) => void;
  /** Shown inside the comparison box, under the emoji or code (the countdown). */
  footer?: ReactNode;
}) {
  const styles = useStyles();
  const emoji = useMemo(() => comparisonOf(code), [code]);
  if (!emoji) {
    return (
      <Notice
        tone="bad"
        title="This pairing can't be compared"
        detail="Its comparison code is malformed, so there is nothing safe to compare. Cancel it and pair again."
        testID="pair.malformed"
      />
    );
  }
  return (
    <View style={styles.comparison}>
      <View style={styles.box}>
        {view === "code" ? (
          <AppText
            variant="title"
            weight="bold"
            mono
            selectable
            accessibilityLabel={`Comparison code ${code.split("").join(" ")}`}
            testID="pair.code"
          >
            {code}
          </AppText>
        ) : (
          <EmojiGrid emoji={emoji} />
        )}
        {footer}
      </View>
      <Button
        label={view === "code" ? "Compare emoji instead" : "Compare a code instead"}
        tone="neutral"
        onPress={() => onViewChange(view === "code" ? "emoji" : "code")}
        testID="pair.view"
      />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    comparison: { gap: SPACE.xs, alignItems: "flex-start" },
    box: {
      alignSelf: "stretch",
      gap: SPACE.xxs,
      padding: SPACE.sm,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
    },
    grid: { gap: SPACE.xs },
    row: { flexDirection: "row", justifyContent: "center" },
    cell: { alignItems: "center", gap: SPACE.xxs, paddingHorizontal: 2 },
    glyph: { fontSize: 28, lineHeight: 34 },
    name: { textAlign: "center" },
  }),
);
