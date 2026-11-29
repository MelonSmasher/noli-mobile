import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { CARD_PADDING, CARD_SHADOW_LIGHT, CONTINUOUS_CORNERS, RADII } from "./metrics";
import { makeStyles } from "./theme";

export interface CardProps {
  readonly children: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}

/**
 * A card: 20 pt corners, 14 pt padding. Dark themes lift it tonally between
 * the screen and grouped sections; light themes keep it on the canvas with the
 * palette's small shadow.
 */
export function Card({ children, style, testID }: CardProps) {
  const styles = useStyles();
  return (
    <View style={[styles.card, style]} testID={testID}>
      {children}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: {
      borderRadius: RADII.card,
      padding: CARD_PADDING,
      backgroundColor: colors.card,
      ...CONTINUOUS_CORNERS,
      ...(colors.appearance === "light"
        ? {
            shadowColor: colors.shadow,
            shadowOpacity: CARD_SHADOW_LIGHT.opacity,
            shadowRadius: CARD_SHADOW_LIGHT.radius,
            shadowOffset: { width: 0, height: CARD_SHADOW_LIGHT.offsetY },
            elevation: 1,
          }
        : {}),
    },
  }),
);
