import { isGlassEffectAPIAvailable } from "expo-glass-effect";
import { Platform } from "react-native";

import { supportsNativeLiquidGlass } from "../lib/native-glass-capability";

export const NATIVE_LIQUID_GLASS_SUPPORTED = supportsNativeLiquidGlass(
  Platform.OS,
  isGlassEffectAPIAvailable(),
);

/**
 * Glass on what the app draws itself. Noli's own surfaces are opaque and only the system chrome
 * stays glass (decision O4 of .noli-port/PORT-PLAN.md), so app-drawn controls never take it.
 */
export const APP_DRAWN_LIQUID_GLASS = false;
