import { useGT } from "gt-react-native";
import { Platform, StyleSheet, View, type ActivityIndicatorProps } from "react-native";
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
  const gt = useGT();
  // The square the indicator it replaces took: React Native's (36 large) on iOS, and on Android
  // the Material indicator upstream drew (48 large), so nothing around it moves.
  const side =
    typeof size === "number" ? size : size === "large" ? (Platform.OS === "android" ? 48 : 36) : 20;
  return (
    <View
      accessible={animating}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: animating }}
      // UIKit's indicator named itself; this one says what the desktop's spinner does.
      accessibilityLabel={gt`Loading`}
      {...viewProps}
      style={[styles.container, style]}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={{ width: side, height: side }}
      >
        {animating || !hidesWhenStopped ? (
          <BrailleSpinner
            size={side}
            animating={animating}
            color={typeof color === "string" ? color : undefined}
          />
        ) : null}
      </View>
    </View>
  );
}

export const AppActivityIndicator = withUniwind(BrailleActivityIndicator, {
  color: { fromClassName: "colorClassName", styleProperty: "accentColor" },
});

const styles = StyleSheet.create({
  container: { alignItems: "center", justifyContent: "center" },
});
