import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Path, Rect, Svg } from "react-native-svg";

import {
  NoliIcon,
  STATUS_GLYPH_SIZE,
  StatusGlyph,
  type IconName,
  type StatusKind,
} from "../../brand";
import { useMotif } from "../../brand/clock/BrandClock";
import { AppText, type TextTone } from "../../ui/AppText";
import { playHaptic } from "../../ui/haptics";
import { RADII, TOUCH_TARGET } from "../../ui/metrics";
import { useTheme, type MobileColors, type StatusTone } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";

/** How long a disclosure chevron turns (T3 mobile `THREAD_DISCLOSURE_TRANSITION_MS`). */
export const DISCLOSURE_MS = 180;

/**
 * T3's disclosure chevron: pointing right while closed, turning 90° to point
 * down over 180 ms when it opens; still under reduced motion.
 */
export function Caret({
  open,
  color,
  size = 12,
}: {
  readonly open: boolean;
  readonly color?: string;
  readonly size?: number;
}) {
  const { colors } = useTheme();
  const { reducedMotion } = useMotif(false);
  const angle = useSharedValue(open ? 0 : -90);
  useEffect(() => {
    angle.set(withTiming(open ? 0 : -90, { duration: reducedMotion ? 0 : DISCLOSURE_MS }));
  }, [angle, open, reducedMotion]);
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${angle.get()}deg` }] }));
  return (
    <Animated.View style={turn} aria-hidden>
      <NoliIcon name="chevron" size={size} color={color ?? colors.muted} />
    </Animated.View>
  );
}

const CHIP_FILL: Record<StatusTone | "neutral", keyof MobileColors> = {
  neutral: "groupedSection",
  ok: "okSoft",
  warn: "warnSoft",
  bad: "badSoft",
  info: "infoSoft",
  merged: "mergedSoft",
};
const CHIP_TEXT: Record<StatusTone | "neutral", TextTone> = {
  neutral: "text2",
  ok: "ok",
  warn: "warn",
  bad: "bad",
  info: "info",
  merged: "merged",
};

/** Desktop `.chip`: a small status word inside a row (exit 0, Interrupted, Failed). */
export function Chip({
  label,
  tone = "neutral",
  leading,
  solid = false,
  testID,
}: {
  readonly label: string;
  readonly tone?: StatusTone | "neutral";
  readonly leading?: ReactNode;
  /** On a coloured surface (a user bubble): the soft fill sits on the card colour, where its text is readable. */
  readonly solid?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const chip = (
    <View style={[styles.chip, { backgroundColor: colors[CHIP_FILL[tone]] }]} testID={testID}>
      {leading}
      <AppText variant="micro" weight="semibold" tone={CHIP_TEXT[tone]} numberOfLines={1}>
        {label}
      </AppText>
    </View>
  );
  return solid ? (
    <View style={[styles.solid, { backgroundColor: colors.card }]}>{chip}</View>
  ) : (
    chip
  );
}

/** Desktop's two-rectangle copy glyph (TimelineItemView `.prompt-copy`). */
function CopyGlyph({ color, size = 13 }: { readonly color: string; readonly size?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke={color}
      strokeWidth={1.3}
    >
      <Rect x={5.5} y={5.5} width={8} height={8} rx={1.5} />
      <Path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </Svg>
  );
}

export type CopyStatus = "idle" | "copied" | "failed";

/** Copies to the system pasteboard with the copy haptic; resolves false when the OS refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    playHaptic("copy");
    return true;
  } catch {
    return false;
  }
}

/** An icon button that copies `text()` and says whether it worked for two seconds. */
export function CopyButton({
  text,
  label,
  testID,
}: {
  readonly text: () => string;
  readonly label: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const [status, setStatus] = useState<CopyStatus>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={
        status === "copied" ? "Copied" : status === "failed" ? "Copy failed, try again" : label
      }
      hitSlop={(TOUCH_TARGET - 24) / 2}
      onPress={() => {
        void copyText(text()).then((copied) => {
          setStatus(copied ? "copied" : "failed");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setStatus("idle"), 2000);
        });
      }}
      style={styles.copy}
      testID={testID}
    >
      {status === "copied" ? (
        <NoliIcon name="check" size={13} color={colors.ok} />
      ) : status === "failed" ? (
        <NoliIcon name="warn" size={13} color={colors.bad} />
      ) : (
        <CopyGlyph color={colors.muted} />
      )}
    </Touchable>
  );
}

/**
 * Desktop `.activity-head`: the one-line, full-width disclosure button every
 * activity, tool, error and input row opens from. `label` is what a screen
 * reader announces; its expanded state is announced with it.
 */
export function DisclosureHead({
  open,
  onToggle,
  accessibilityLabel,
  disabled = false,
  children,
  style,
  testID,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly children: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded: disabled ? undefined : open, disabled }}
      disabled={disabled}
      onPress={onToggle}
      style={[styles.head, style]}
      testID={testID}
    >
      {children}
    </Touchable>
  );
}

/** Width of a row's icon column (T3 `WorkLog.tsx`'s 24 px icon slot, desktop `.activity-icon`). */
export const ICON_COLUMN = 24;
/** Size of the glyph in the icon column (T3 mobile's 14 px work-row symbols). */
export const ICON_GLYPH = 14;
/** Width of a row's caret column: T3's 12 px chevron (desktop `.activity-caret`). */
export const CARET_COLUMN = 12;
/** Gap between a row's columns (T3 `gap-1.5`, desktop `.activity-head` column-gap). */
export const ROW_COLUMN_GAP = 6;
/** A row's side padding (T3 `px-0.5`). */
const ROW_PADDING = 2;
/** A one-line row's height (T3 mobile `min-h-8`). */
export const ROW_HEIGHT = 32;
/** Where every row's label starts: its body text and details line up with it. */
export const LABEL_INSET = ROW_PADDING + ICON_COLUMN + ROW_COLUMN_GAP;

/** A 14 px Noli icon centred in the row's fixed 24 px icon column (T3's work-row icon slot). */
export function ActivityIcon({
  name,
  color,
  children,
}: {
  readonly name?: IconName;
  readonly color?: string;
  readonly children?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.icon} aria-hidden>
      {children ??
        (name ? <NoliIcon name={name} size={ICON_GLYPH} color={color ?? colors.muted} /> : null)}
    </View>
  );
}

/** A row's status: the kind its operation is in and the tensed words its glyph says. */
export interface RowStatus {
  readonly kind: StatusKind;
  readonly label: string;
  /** The glyph is the row's one action (a pending forge write: review it in the dock). */
  readonly onPress?: () => void;
}

/**
 * T3's work-log row (`WorkLog.tsx`, mobile `thread-work-log.tsx`), the one
 * row primitive of the timeline (desktop `.activity-head`): a 32 px
 * row, the 14 px identity icon in a fixed 24 px column, the label from the
 * same x on every row, then the status slot and a 12 px chevron, each in its
 * own fixed column whether or not the row has one, 6 px apart and
 * with no box. A row with `onToggle` is its disclosure button; one with
 * `onPress` is a button that goes somewhere (a sub-agent's thread), with a
 * right-pointing chevron. Its spoken label ends with the status's words
 * unless it already says them.
 */
export function RowHead({
  icon,
  children,
  status,
  open,
  onToggle,
  onPress,
  caret = onToggle !== undefined || onPress !== undefined,
  caretSlot,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
  style,
  testID,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly status: RowStatus | null;
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly onPress?: () => void;
  /** Draw the caret; its column is kept either way. */
  readonly caret?: boolean;
  /** What the caret column holds instead (a separate details button). */
  readonly caretSlot?: ReactNode;
  readonly accessibilityLabel: string;
  readonly accessibilityHint?: string;
  readonly disabled?: boolean;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  // Only a button carries a hint (VoiceOver reads it after a pause, TalkBack
  // as the action's description); a disclosure head or a plain row says it
  // as part of its label instead, so nothing in it goes unspoken.
  const hint = onPress && !onToggle ? accessibilityHint : undefined;
  const label =
    hint === undefined && accessibilityHint
      ? `${accessibilityLabel}. ${accessibilityHint}`
      : accessibilityLabel;
  const spoken =
    status &&
    !label.toLowerCase().includes(status.label.toLowerCase()) &&
    !hint?.includes(status.label)
      ? `${label}. ${status.label}`
      : label;
  const columns = (
    <>
      <View style={styles.icon}>{icon}</View>
      <View style={styles.label}>{children}</View>
      <View style={styles.statusSlot}>
        {status ? (
          <StatusGlyph
            kind={status.kind}
            label={status.label}
            {...(status.onPress ? { onPress: status.onPress } : {})}
            {...(testID ? { testID: `${testID}.status` } : {})}
          />
        ) : null}
      </View>
      <View style={styles.caretSlot}>
        {caretSlot ??
          (!caret ? null : onPress ? (
            <View style={styles.forward} aria-hidden>
              <NoliIcon name="chevron" size={12} color={colors.muted} />
            </View>
          ) : (
            <Caret open={!!open} />
          ))}
      </View>
    </>
  );
  if (onToggle)
    return (
      <DisclosureHead
        open={!!open}
        onToggle={onToggle}
        accessibilityLabel={spoken}
        disabled={disabled}
        {...(style ? { style } : {})}
        {...(testID ? { testID } : {})}
      >
        {columns}
      </DisclosureHead>
    );
  if (onPress)
    return (
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        {...(hint ? { accessibilityHint: hint } : {})}
        disabled={disabled}
        onPress={onPress}
        style={[styles.head, style]}
        testID={testID}
      >
        {columns}
      </Touchable>
    );
  // A row with its own buttons (an actionable glyph, a details button) lets
  // each be reached on its own; otherwise the row is read as one element.
  const parts = !!status?.onPress || caretSlot !== undefined;
  return (
    <View
      accessible={!parts}
      accessibilityLabel={parts ? undefined : spoken}
      style={[styles.head, style]}
      testID={testID}
    >
      {columns}
    </View>
  );
}

/** Small mono title above a section of tool output (desktop `.section-title`). */
export function SectionTitle({ children }: { readonly children: ReactNode }) {
  return (
    <AppText variant="micro" tone="muted" mono style={styles.sectionTitle}>
      {children}
    </AppText>
  );
}

export const styles = StyleSheet.create({
  solid: { borderRadius: 6, overflow: "hidden" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  copy: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  head: {
    minHeight: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: ROW_COLUMN_GAP,
    paddingHorizontal: ROW_PADDING,
    paddingVertical: 2,
    borderRadius: 6,
  },
  icon: {
    width: ICON_COLUMN,
    minHeight: 20,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  label: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: ROW_COLUMN_GAP,
  },
  statusSlot: {
    width: STATUS_GLYPH_SIZE,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  forward: { transform: [{ rotate: "-90deg" }] },
  caretSlot: {
    width: CARET_COLUMN,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sectionTitle: {
    marginBottom: 6,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RADII.input,
    overflow: "hidden",
  },
});
