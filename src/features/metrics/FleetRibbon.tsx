import { useId, useState } from "react";
import {
  I18nManager,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";

import { AppText } from "../../ui/AppText";
import { playHaptic } from "../../ui/haptics";
import { RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { ribbonShares, type RibbonSegment } from "./fleet";

const PERCENT = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
/** Below this share a segment is too narrow to label inside. */
const LABEL_SHARE = 0.18;
/** Width of the fade over a chip row that runs past the edge (the composer pills' fade). */
const ROW_FADE = 24;

export interface FleetRibbonProps {
  readonly label: string;
  readonly total: string;
  readonly segments: readonly RibbonSegment[];
  readonly picked: string | null;
  readonly onPick: (key: string) => void;
  readonly testID?: string;
}

/**
 * One measure split across machines (desktop `FleetRibbon.svelte`). Widths
 * stay proportional when a machine is picked; the others dim so the fleet
 * context never disappears. Unknown amounts take no width.
 */
export function FleetRibbon({ label, total, segments, picked, onPick, testID }: FleetRibbonProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { shares, unknown } = ribbonShares(segments);
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.measure}>
        <AppText variant="caption" tone="muted">
          {label}
        </AppText>
        <AppText variant="headline" weight="semibold" style={styles.figure}>
          {total}
        </AppText>
      </View>
      <View accessibilityLabel={`${label} by machine`} style={styles.ribbon}>
        {shares.length ? (
          shares.map(({ segment, share }) => {
            const selected = picked === segment.key;
            return (
              <Touchable
                key={segment.key}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`${segment.label}: ${segment.text}, ${PERCENT.format(share)} of ${label.toLowerCase()}${segment.note ? `. ${segment.note}` : ""}`}
                onPress={() => {
                  playHaptic("selection");
                  onPick(segment.key);
                }}
                style={[
                  styles.segment,
                  { flexGrow: share, backgroundColor: segment.color },
                  picked !== null && !selected && styles.dim,
                ]}
                testID={testID ? `${testID}.${segment.key}` : undefined}
              >
                {share >= LABEL_SHARE ? (
                  <AppText
                    variant="caption"
                    weight="semibold"
                    numberOfLines={1}
                    aria-hidden
                    style={{ color: colors.screen }}
                  >
                    {`${segment.label} ${PERCENT.format(share)}`}
                  </AppText>
                ) : null}
              </Touchable>
            );
          })
        ) : (
          <View style={styles.nothing}>
            <AppText variant="caption" tone="muted">
              {unknown ? "Amounts unknown" : "Nothing recorded"}
            </AppText>
          </View>
        )}
      </View>
    </View>
  );
}

export interface MachineChip {
  readonly key: string;
  readonly label: string;
  /** Empty for none. */
  readonly detail: string;
  /** The shared partial-cost wording when `detail` is an amount that leaves costs out. */
  readonly note?: string | null;
  /** Empty for no colour dot. */
  readonly color: string;
}

export interface MachineChipsProps {
  readonly chips: readonly MachineChip[];
  readonly picked: string | null;
  readonly onPick: (key: string | null) => void;
  readonly accessibilityLabel: string;
  /** Label of the chip that clears the pick; null for a plain machine picker. */
  readonly allLabel?: string | null;
  readonly testID?: string;
}

/** "All machines" and one chip per machine; tapping the picked chip returns to the fleet. */
export function MachineChips({
  chips,
  picked,
  onPick,
  accessibilityLabel,
  allLabel = "All machines",
  testID,
}: MachineChipsProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [row, setRow] = useState({ width: 0, content: 0, offset: 0 });
  const chip = (
    key: string | null,
    text: string,
    detail: string | null,
    color: string | null,
    note: string | null = null,
  ) => {
    const selected = picked === key;
    const named = detail ? `${text}, ${detail}` : text;
    return (
      <Touchable
        key={key ?? "all"}
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={note ? `${named}. ${note}` : named}
        onPress={() => {
          playHaptic("selection");
          onPick(key === null || selected ? null : key);
        }}
        style={styles.chipTarget}
        testID={testID ? `${testID}.${key ?? "all"}` : undefined}
      >
        <View
          style={[
            styles.chip,
            { borderColor: selected ? (color ?? colors.text) : colors.border },
            selected && { backgroundColor: colors.groupedSection },
          ]}
        >
          {color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
          <AppText variant="label" tone={selected ? "text" : "text2"} numberOfLines={1}>
            {text}
          </AppText>
          {detail ? (
            <AppText variant="label" tone="muted" numberOfLines={1}>
              {detail}
            </AppText>
          ) : null}
        </View>
      </Touchable>
    );
  };
  return (
    <View style={styles.chipRow}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="radiogroup"
        accessibilityLabel={accessibilityLabel}
        contentContainerStyle={styles.chips}
        onLayout={(event) => setRow({ ...row, width: event.nativeEvent.layout.width })}
        onContentSizeChange={(width) => setRow({ ...row, content: width })}
        onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) =>
          setRow({ ...row, offset: event.nativeEvent.contentOffset.x })
        }
        scrollEventThrottle={32}
        testID={testID}
      >
        {allLabel === null ? null : chip(null, allLabel, null, null)}
        {chips.map((item) =>
          chip(item.key, item.label, item.detail || null, item.color || null, item.note ?? null),
        )}
      </ScrollView>
      {chipsCut(row) ? (
        <TrailingFade color={colors.screen} testID={testID ? `${testID}.fade` : undefined} />
      ) : null}
    </View>
  );
}

/** Whether chips run past the row's trailing edge from where it is scrolled. */
export function chipsCut(row: { width: number; content: number; offset: number }): boolean {
  return row.width > 0 && row.content - row.offset > row.width + 1;
}

/**
 * Fades the trailing edge of a row whose chips run past it, so a cut-off
 * chip reads as "more this way" (the composer pills' ClippedRow pattern).
 */
function TrailingFade({ color, testID }: { readonly color: string; readonly testID?: string }) {
  const id = `chipFade${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  const rtl = I18nManager.isRTL;
  return (
    <View pointerEvents="none" style={fade.edge} testID={testID}>
      <Svg width={ROW_FADE} height="100%">
        <Defs>
          <LinearGradient id={id} x1={rtl ? 1 : 0} y1={0} x2={rtl ? 0 : 1} y2={0}>
            <Stop offset={0} stopColor={color} stopOpacity={0} />
            <Stop offset={1} stopColor={color} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width={ROW_FADE} height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

const fade = StyleSheet.create({
  // `end` is the trailing edge in either direction.
  edge: { position: "absolute", top: 0, bottom: 0, end: 0, width: ROW_FADE },
});

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    row: { gap: SPACE.xs },
    measure: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "baseline",
      gap: SPACE.sm,
    },
    figure: { fontVariant: ["tabular-nums"] },
    ribbon: { flexDirection: "row", gap: 3, height: 38 },
    segment: {
      flexBasis: 0,
      minWidth: 6,
      borderRadius: 4,
      justifyContent: "center",
      paddingHorizontal: SPACE.sm,
      overflow: "hidden",
    },
    dim: { opacity: 0.22 },
    nothing: {
      flex: 1,
      justifyContent: "center",
      paddingHorizontal: SPACE.sm,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.borderStrong,
      borderRadius: RADII.input,
    },
    chipRow: { minWidth: 0 },
    chips: { gap: SPACE.xs, paddingVertical: SPACE.xxs },
    chipTarget: { minHeight: TOUCH_TARGET, justifyContent: "center" },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xs,
      height: 32,
      paddingHorizontal: SPACE.sm,
      borderWidth: 1,
      borderRadius: RADII.pill,
    },
    dot: { width: 9, height: 9, borderRadius: 3 },
  }),
);
