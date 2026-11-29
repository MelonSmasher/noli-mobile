import { BlurView } from "expo-blur";
import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { CONTINUOUS_CORNERS, GLASS_SHADOW, RADII, SPACE } from "./metrics";
import { useTheme } from "./theme";

export interface GlassCapsuleProps {
  readonly children: ReactNode;
  /** Placement of the capsule itself (flex, margins); its look is fixed. */
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}

/** iOS 26+ Liquid Glass; checked once (the API probe is synchronous and stable). */
export const LIQUID_GLASS = Platform.OS === "ios" && isGlassEffectAPIAvailable();

/**
 * A floating capsule of controls (the thread header's capsule, Home's bottom
 * bar). Liquid Glass where the OS has it; elsewhere a blur with the theme's
 * glass tint. Radius 32; the only shadowed chrome (iOS).
 */
export function GlassCapsule({ children, style, testID }: GlassCapsuleProps) {
  const { appearance, colors } = useTheme();
  const shadow =
    Platform.OS === "ios"
      ? {
          shadowColor: colors.shadow,
          shadowOpacity: GLASS_SHADOW.opacity[appearance],
          shadowRadius: GLASS_SHADOW.radius,
          shadowOffset: { width: 0, height: GLASS_SHADOW.offsetY },
        }
      : null;
  if (LIQUID_GLASS) {
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme={appearance}
        style={[styles.capsule, shadow, style]}
        testID={testID}
      >
        {children}
      </GlassView>
    );
  }
  // The shadow sits outside the clipped blur, which would otherwise cut it off.
  return (
    <View style={[styles.shadowHost, shadow, style]} testID={testID}>
      <View style={[styles.capsule, styles.clip, { borderColor: colors.border }]}>
        <BlurView
          tint={appearance}
          intensity={GLASS_SHADOW.blurIntensity}
          style={StyleSheet.absoluteFill}
        />
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.glassTint }]} />
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: SPACE.xxs,
    borderRadius: RADII.glass,
    ...CONTINUOUS_CORNERS,
  },
  clip: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  shadowHost: { borderRadius: RADII.glass },
});
