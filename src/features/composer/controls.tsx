import { useId, type ReactNode } from "react";
import {
  ActivityIndicator,
  I18nManager,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";

import { AppText } from "../../ui/AppText";
import { RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme, type MobileColors } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { ComposerIcon, type ComposerIconName } from "./icons";

export type ControlTone = "neutral" | "accent" | "danger";

const TONE: Record<ControlTone, { fg: keyof MobileColors; bg: keyof MobileColors }> = {
  neutral: { fg: "text2", bg: "card" },
  accent: { fg: "accentText", bg: "accentSoft" },
  danger: { fg: "badText", bg: "badSoft" },
};

export interface ComposerButtonProps {
  readonly icon?: ComposerIconName;
  /** Visible text; icon-only buttons need `accessibilityLabel`. */
  readonly label?: string;
  readonly accessibilityLabel: string;
  readonly accessibilityHint?: string;
  readonly onPress: () => void;
  readonly onLongPress?: () => void;
  /** Press and release (push-to-talk dictation). */
  readonly onPressIn?: () => void;
  readonly onPressOut?: () => void;
  readonly accessibilityActions?: AccessibilityActionInfo[];
  readonly onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  readonly tone?: ControlTone;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly selected?: boolean;
  readonly compact?: boolean;
  readonly testID?: string;
}

/** The composer's round controls (desktop `.bar .btn.icon-button`) with a full touch target. */
export function ComposerButton({
  icon,
  label,
  accessibilityLabel,
  accessibilityHint,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  accessibilityActions,
  onAccessibilityAction,
  tone = "neutral",
  disabled = false,
  busy = false,
  selected,
  compact = false,
  testID,
}: ComposerButtonProps) {
  const { colors } = useTheme();
  const styles = useStyles();
  const fg = disabled ? colors.muted : colors[TONE[tone].fg];
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy, selected }}
      disabled={disabled || busy}
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      hitSlop={compact ? 6 : undefined}
      style={styles.target}
      testID={testID}
    >
      <View
        style={[
          styles.face,
          label ? styles.withLabel : null,
          compact ? styles.compact : null,
          { backgroundColor: disabled ? colors.card : colors[TONE[tone].bg] },
        ]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={fg} />
        ) : icon ? (
          <ComposerIcon name={icon} color={fg} size={compact ? 15 : 18} />
        ) : null}
        {label ? (
          <AppText variant="label" weight="semibold" style={{ color: fg }} numberOfLines={1}>
            {label}
          </AppText>
        ) : null}
      </View>
    </Touchable>
  );
}

/**
 * A dock that grows out of the composer's top edge (desktop `.queue`,
 * `.notice-dock`, `.error-dock`): inset, rounded on top, tucked under the box.
 */
export function Dock({
  children,
  tone = "neutral",
  accessibilityLabel,
  style,
  testID,
}: {
  readonly children: ReactNode;
  readonly tone?: "neutral" | "warn" | "bad";
  readonly accessibilityLabel?: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.dock,
        tone === "warn"
          ? { backgroundColor: colors.warnSoft }
          : tone === "bad"
            ? { backgroundColor: colors.badSoft }
            : null,
        style,
      ]}
      testID={testID}
    >
      {children}
    </View>
  );
}

/** One line of a dock: text that wraps, then its actions. */
export function DockRow({
  children,
  actions,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>{children}</View>
      {actions ? <View style={styles.rowActions}>{actions}</View> : null}
    </View>
  );
}

/** Space a dock leaves under itself for the box to overlap. */
export const DOCK_TUCK = 22;

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    target: {
      minWidth: TOUCH_TARGET,
      minHeight: TOUCH_TARGET,
      alignItems: "center",
      justifyContent: "center",
    },
    face: {
      minWidth: 34,
      height: 34,
      borderRadius: RADII.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder,
      alignItems: "center",
      justifyContent: "center",
      flexDirection: "row",
      gap: SPACE.xxs * 2,
    },
    withLabel: { paddingHorizontal: SPACE.sm },
    compact: { minWidth: 28, height: 28 },
    dock: {
      marginHorizontal: SPACE.md,
      marginBottom: -DOCK_TUCK,
      paddingTop: SPACE.xs,
      paddingBottom: DOCK_TUCK + SPACE.xs,
      paddingHorizontal: SPACE.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: 0,
      borderColor: colors.composerBorder,
      borderTopLeftRadius: 18,
      borderTopRightRadius: 18,
      backgroundColor: colors.groupedSection,
    },
    row: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    rowText: { flex: 1, minWidth: 0 },
    rowActions: { flexDirection: "row", alignItems: "center" },
  }),
);

/** Width of the fade at a clipped row's trailing edge. */
export const ROW_FADE = 16;

/**
 * A row that takes the space left beside the composer's buttons and clips
 * what scrolls past it (so the session pills can't scroll under
 * Attach), fading into the composer's background at its trailing edge: the
 * right in LTR, the left in RTL.
 */
export function ClippedRow({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  const id = `rowFade${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  const rtl = I18nManager.isRTL;
  return (
    <View style={clipped.row}>
      {children}
      <View pointerEvents="none" style={clipped.fade}>
        <Svg width={ROW_FADE} height="100%">
          <Defs>
            <LinearGradient id={id} x1={rtl ? 1 : 0} y1={0} x2={rtl ? 0 : 1} y2={0}>
              <Stop offset={0} stopColor={colors.composerBackground} stopOpacity={0} />
              <Stop offset={1} stopColor={colors.composerBackground} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect width={ROW_FADE} height="100%" fill={`url(#${id})`} />
        </Svg>
      </View>
    </View>
  );
}

const clipped = StyleSheet.create({
  row: { flex: 1, minWidth: 0, overflow: "hidden" },
  // `end` is the trailing edge in either direction.
  fade: { position: "absolute", top: 0, bottom: 0, end: 0, width: ROW_FADE },
});
