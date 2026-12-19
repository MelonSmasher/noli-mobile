import { StyleSheet, View, type ActivityIndicatorProps } from "react-native";
import { withUniwind } from "uniwind";

import { BrailleSpinner } from "../brand/BrailleSpinner";

/**
 * Noli's spinner is the braille trail (noli/docs/internals/11_design-language.md), on both
 * platforms, in the same square the platform's indicator took so nothing around it moves.
 */
function BrailleActivityIndicator({
  animating = true,
  color,
  hidesWhenStopped = true,
  size = "small",
  style,
  ...viewProps
}: ActivityIndicatorProps) {
  const side = typeof size === "number" ? size : size === "large" ? 36 : 20;
  return (
    <View
      accessible={animating}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: animating }}
      {...viewProps}
      style={[styles.container, { width: side, height: side }, style]}
    >
      {animating || !hidesWhenStopped ? (
        <BrailleSpinner size={side} color={typeof color === "string" ? color : undefined} />
      ) : null}
    </View>
  );
}

export const AppActivityIndicator = withUniwind(BrailleActivityIndicator, {
  color: { fromClassName: "colorClassName", styleProperty: "accentColor" },
});

const styles = StyleSheet.create({
  container: { alignItems: "center", justifyContent: "center" },
});
