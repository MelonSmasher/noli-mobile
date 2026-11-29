import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { AppText } from "./AppText";
import { RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { useTheme } from "./theme";
import { Touchable } from "./Touchable";

export type ButtonTone = "accent" | "neutral";

export interface ButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  /** Accent fills with the theme's button colour; neutral sits tonally on its surface. */
  readonly tone?: ButtonTone;
  readonly disabled?: boolean;
  /** Shows a spinner before the label (e.g. "Installing…"). */
  readonly busy?: boolean;
  readonly leading?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}

/** A compact pill button (card actions); a full touch target around a 32 pt visual. */
export function Button({
  label,
  onPress,
  tone = "accent",
  disabled = false,
  busy = false,
  leading,
  accessibilityLabel,
  testID,
}: ButtonProps) {
  const { colors } = useTheme();
  const accent = tone === "accent";
  const textTone = accent ? "onAccent" : "text";
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={{ top: (TOUCH_TARGET - HEIGHT) / 2, bottom: (TOUCH_TARGET - HEIGHT) / 2 }}
      testID={testID}
    >
      <View
        style={[
          styles.button,
          { backgroundColor: accent ? colors.accent : colors.groupedSection },
          disabled && !busy && styles.disabled,
        ]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={accent ? colors.onAccent : colors.text} />
        ) : (
          leading
        )}
        <AppText variant="footnote" weight="semibold" tone={textTone} numberOfLines={1}>
          {label}
        </AppText>
      </View>
    </Touchable>
  );
}

const HEIGHT = 32;

const styles = StyleSheet.create({
  button: {
    minHeight: HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingHorizontal: SPACE.md,
    borderRadius: RADII.pill,
  },
  disabled: { opacity: 0.45 },
});
