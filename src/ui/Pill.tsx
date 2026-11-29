import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { AppText, type TextTone } from "./AppText";
import { RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { useTheme, type MobileColors, type StatusTone } from "./theme";
import { Touchable } from "./Touchable";

export type PillTone = "neutral" | "accent" | StatusTone;

const FILL: Record<PillTone, keyof MobileColors> = {
  neutral: "groupedSection",
  accent: "accentSoft",
  ok: "okSoft",
  warn: "warnSoft",
  bad: "badSoft",
  info: "infoSoft",
  merged: "mergedSoft",
};

const TEXT: Record<PillTone, TextTone> = {
  neutral: "text2",
  accent: "accent",
  ok: "ok",
  warn: "warn",
  bad: "bad",
  info: "info",
  merged: "merged",
};

export interface PillProps {
  readonly label: string;
  readonly tone?: PillTone;
  readonly leading?: ReactNode;
  /** A pressable pill (chip) keeps a 44/48 pt touch target around its visual. */
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

/** Status words and chips (Draft, PR !12, counts): full-round, soft fill, contrast-safe text. */
export function Pill({
  label,
  tone = "neutral",
  leading,
  onPress,
  accessibilityLabel,
  testID,
}: PillProps) {
  const { colors } = useTheme();
  const body = (
    <View style={[styles.pill, { backgroundColor: colors[FILL[tone]] }]}>
      {leading}
      <AppText variant="label" weight="semibold" tone={TEXT[tone]} numberOfLines={1}>
        {label}
      </AppText>
    </View>
  );
  if (!onPress) {
    return (
      <View testID={testID} accessibilityLabel={accessibilityLabel}>
        {body}
      </View>
    );
  }
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      hitSlop={{ top: (TOUCH_TARGET - 26) / 2, bottom: (TOUCH_TARGET - 26) / 2 }}
      testID={testID}
    >
      {body}
    </Touchable>
  );
}

export interface BadgeProps {
  /** A count (accent, hidden at zero), or a quiet label shown as is, e.g. "0" or "—". */
  readonly count: number | string;
  readonly testID?: string;
}

/** A small count bubble on a capsule button or row: accent counts, quiet labels. */
export function Badge({ count, testID }: BadgeProps) {
  const { colors } = useTheme();
  if (typeof count === "number" && count <= 0) return null;
  const quiet = typeof count === "string";
  return (
    <View
      style={[styles.badge, { backgroundColor: quiet ? colors.groupedSection : colors.accent }]}
      testID={testID}
    >
      <AppText
        variant="micro"
        weight="bold"
        tone={quiet ? "muted" : "onAccent"}
        maxFontSizeMultiplier={1.2}
      >
        {quiet ? count : count > 99 ? "99+" : String(count)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 26,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: SPACE.xxs,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADII.pill,
  },
  badge: {
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: RADII.pill,
    alignItems: "center",
    justifyContent: "center",
  },
});
