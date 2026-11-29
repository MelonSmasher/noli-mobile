import { StyleSheet, View } from "react-native";

import { AppText } from "./AppText";
import { Card } from "./Card";
import { RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { makeStyles } from "./theme";
import { Touchable } from "./Touchable";

export interface EmptyStateAction {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
}

export interface EmptyStateProps {
  readonly title: string;
  readonly detail: string;
  readonly action?: EmptyStateAction;
  /** "plain" centres on the screen; "card" sits inside a list (T3 `EmptyState`). */
  readonly variant?: "plain" | "card";
  readonly testID?: string;
}

export function EmptyState({ title, detail, action, variant = "plain", testID }: EmptyStateProps) {
  const styles = useStyles();
  const plain = variant === "plain";
  const content = (
    <>
      <AppText
        variant={plain ? "title" : "headline"}
        weight="bold"
        accessibilityRole="header"
        style={plain && styles.centred}
      >
        {title}
      </AppText>
      <AppText
        variant={plain ? "body" : "footnote"}
        tone="muted"
        style={[styles.detail, plain && styles.centred]}
      >
        {detail}
      </AppText>
      {action ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          style={[styles.action, !plain && styles.actionStart]}
          testID={action.testID}
        >
          <AppText variant="footnote" weight="bold" tone="onAccent">
            {action.label}
          </AppText>
        </Touchable>
      ) : null}
    </>
  );
  return plain ? (
    <View style={styles.plain} testID={testID}>
      {content}
    </View>
  ) : (
    <Card testID={testID}>{content}</Card>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    plain: { alignItems: "center", paddingHorizontal: SPACE.xl, paddingVertical: SPACE.xl },
    centred: { textAlign: "center" },
    detail: { marginTop: SPACE.xs },
    action: {
      minHeight: TOUCH_TARGET,
      justifyContent: "center",
      marginTop: SPACE.lg,
      paddingHorizontal: SPACE.lg,
      borderRadius: RADII.pill,
      backgroundColor: colors.accent,
    },
    actionStart: { alignSelf: "flex-start", marginTop: SPACE.md },
  }),
);
