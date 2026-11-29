import { StyleSheet, View } from "react-native";

import { AppText } from "./AppText";
import { Icon } from "./Icon";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { useTheme, type StatusTone } from "./theme";
import { Touchable } from "./Touchable";

export type NoticeTone = Extract<StatusTone, "info" | "warn" | "bad">;

export interface NoticeProps {
  readonly tone: NoticeTone;
  readonly title: string;
  readonly detail?: string;
  /** Makes the whole banner a button (e.g. the forge-approval banner opens Tasks). */
  readonly onPress?: () => void;
  readonly testID?: string;
}

/** An inline banner: soft status fill, contrast-safe status text, optional action. */
export function Notice({ tone, title, detail, onPress, testID }: NoticeProps) {
  const { colors } = useTheme();
  const body = (
    <View style={[styles.notice, { backgroundColor: colors[`${tone}Soft`] }]}>
      <Icon name={tone === "info" ? "info" : "warning"} color={colors[`${tone}Text`]} size={16} />
      <View style={styles.text}>
        <AppText variant="footnote" weight="semibold" tone={tone}>
          {title}
        </AppText>
        {detail ? (
          <AppText variant="footnote" tone={tone}>
            {detail}
          </AppText>
        ) : null}
      </View>
      {onPress ? <Icon name="chevronRight" color={colors[`${tone}Text`]} size={12} /> : null}
    </View>
  );
  if (!onPress) {
    return (
      <View accessibilityRole="alert" testID={testID}>
        {body}
      </View>
    );
  }
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${title}. ${detail}` : title}
      onPress={onPress}
      testID={testID}
    >
      {body}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  notice: {
    minHeight: TOUCH_TARGET,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    borderRadius: RADII.input,
    ...CONTINUOUS_CORNERS,
  },
  text: { flex: 1, gap: 2 },
});
