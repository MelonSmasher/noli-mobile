import { StyleSheet, View } from "react-native";

import { Icon, type IconName } from "./Icon";
import { TOUCH_TARGET } from "./metrics";
import { Badge } from "./Pill";
import { useTheme } from "./theme";
import { Touchable } from "./Touchable";

export interface IconButtonProps {
  readonly icon: IconName;
  /** Required: icon-only buttons have no visible text. */
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly onLongPress?: () => void;
  /** Count shown as a badge (0 or undefined hides it), or a quiet label shown as is ("0", "—"). */
  readonly badge?: number | string;
  /** What the badge counts, read instead of the bare number ("3 agents running"). */
  readonly badgeLabel?: string;
  /** Something inside needs attention (e.g. an agent awaiting approval). */
  readonly attention?: boolean;
  readonly disabled?: boolean;
  readonly testID?: string;
}

/** An icon button with a full touch target (44 pt iOS / 48 dp Android). */
export function IconButton({
  icon,
  accessibilityLabel,
  onPress,
  onLongPress,
  badge,
  badgeLabel,
  attention = false,
  disabled = false,
  testID,
}: IconButtonProps) {
  const { colors } = useTheme();
  const label =
    typeof badge === "string" || (badge && badge > 0)
      ? `${accessibilityLabel}, ${badgeLabel ?? (badge === "—" ? "unknown" : badge)}`
      : accessibilityLabel;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={attention ? `${label}, needs attention` : label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={[styles.button, disabled && styles.disabled]}
      testID={testID}
    >
      {attention ? <View style={[styles.glow, { backgroundColor: colors.warnSoft }]} /> : null}
      <Icon name={icon} color={attention ? colors.warnText : colors.text} size={20} />
      {badge ? (
        <View style={styles.badge}>
          <Badge count={badge} />
        </View>
      ) : null}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  disabled: { opacity: 0.45 },
  glow: { position: "absolute", width: 34, height: 34, borderRadius: 17 },
  badge: { position: "absolute", top: 4, right: 2 },
});
