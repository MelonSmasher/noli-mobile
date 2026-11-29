import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";

import { AppText } from "./AppText";
import { playHaptic } from "./haptics";
import { Icon } from "./Icon";
import { SPACE, TOUCH_TARGET } from "./metrics";
import { MOTION, useReducedMotion } from "./motion";
import { useTheme } from "./theme";
import { Touchable } from "./Touchable";

export interface SectionHeaderProps {
  readonly title: string;
  /**
   * Shown as "Title (n)" while collapsed (T3 shows the count only then);
   * omitted when unknown, never shown as 0 for missing data.
   */
  readonly count?: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly testID?: string;
}

/**
 * A collapsible shelf title (T3 `ThreadListV2Section`, thread-list-v2-items
 * 137-212): the name, a hairline rule to the edge, and a chevron that turns
 * up while the shelf is open. "Snoozed (2)" collapsed, "Snoozed" open.
 */
export function SectionHeader({ title, count, collapsed, onToggle, testID }: SectionHeaderProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const chevron = useAnimatedStyle(() => {
    const rotate = collapsed ? "0deg" : "180deg";
    return {
      transform: [{ rotate: reduced ? rotate : withTiming(rotate, { duration: MOTION.fade.in }) }],
    };
  }, [collapsed, reduced]);
  const counted = count === undefined ? title : `${title} (${count})`;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={counted}
      accessibilityState={{ expanded: !collapsed }}
      onPress={() => {
        playHaptic("selection");
        onToggle();
      }}
      style={styles.header}
      testID={testID}
    >
      <AppText variant="caption" tone="muted" weight="medium">
        {collapsed ? counted : title}
      </AppText>
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <Animated.View style={chevron}>
        <Icon name="chevronDown" color={colors.muted} size={10} />
      </Animated.View>
    </Touchable>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: TOUCH_TARGET,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md + SPACE.xxs,
  },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
});
