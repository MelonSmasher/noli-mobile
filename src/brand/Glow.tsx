import { type ReactNode, useId, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  interpolateColor,
  type SharedValue,
  useAnimatedStyle,
} from "react-native-reanimated";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";

import { useTheme } from "../ui/theme";
import { useMotif } from "./clock/BrandClock";
import { glowStrength, sweepPosition } from "./motion";
import { fade } from "./paint";
import { svgIdPrefix } from "./svg-node";

/**
 * The outcome and attention glows (desktop `status-glow`, `attention-glow`):
 * a 3 px halo at 25 % rising to 5 px at 65 % plus 12 px at 40 % at 17.95 % of
 * the 7.8 s cycle and resting again from 35.9 %, on the shared 24 fps
 * phase-locked clock. React Native has no text or SVG shadows, so the halo
 * is a `boxShadow` on a shape behind the content. Reduced motion holds 5 px
 * at 35 %.
 */
export function glowShadows([clear, full]: readonly [string, string], strength: number) {
  "worklet";
  // `full` is the glow colour at 100 %: alpha runs linearly from `clear`.
  const at = (alpha: number) => interpolateColor(alpha, [0, 1], [clear, full]);
  return [
    { offsetX: 0, offsetY: 0, blurRadius: 3 + 2 * strength, color: at(0.25 + 0.4 * strength) },
    { offsetX: 0, offsetY: 0, blurRadius: 12 * strength, color: at(0.4 * strength) },
  ];
}

function MovingHalo({
  colors,
  locked,
  shape,
}: {
  readonly colors: readonly [string, string];
  readonly locked: SharedValue<number>;
  readonly shape: ViewStyle;
}) {
  const style = useAnimatedStyle(() => ({
    boxShadow: glowShadows(colors, glowStrength(locked.value)),
  }));
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, shape, style]} />;
}

export function Glow({
  color,
  active = true,
  radius,
  children,
  testID,
}: {
  /** Status glow: the glyph's own colour; attention glow: the warn colour. */
  readonly color: string;
  readonly active?: boolean;
  /** Corner radius of the glowing shape (half the size for a round glyph). */
  readonly radius: number;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const { animate, reducedMotion, clock } = useMotif(active);
  const shape: ViewStyle = { borderRadius: radius };
  let halo: ReactNode = null;
  const pair = [fade(color, 0), fade(color, 1)] as const;
  if (active && animate) {
    halo = <MovingHalo colors={pair} locked={clock.locked} shape={shape} />;
  } else if (active) {
    const still = reducedMotion
      ? [{ offsetX: 0, offsetY: 0, blurRadius: 5, color: fade(color, 0.35) }]
      : glowShadows(pair, 0);
    halo = (
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, shape, { boxShadow: still }]}
        testID={testID && `${testID}.halo`}
      />
    );
  }
  return (
    <View testID={testID}>
      {halo}
      {children}
    </View>
  );
}

/** CSS `linear-gradient(105deg, …)`: the gradient line through a w×h box's centre. */
export function gradientLine(width: number, height: number, degrees: number) {
  const radians = (degrees * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  return {
    x1: width / 2 - dx * half,
    y1: height / 2 - dy * half,
    x2: width / 2 + dx * half,
    y2: height / 2 + dy * half,
  };
}

function MovingSweep({
  locked,
  width,
  children,
}: {
  readonly locked: SharedValue<number>;
  readonly width: number;
  readonly children: ReactNode;
}) {
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: sweepPosition(locked.value) * width }],
  }));
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      {children}
    </Animated.View>
  );
}

/**
 * A live timeline row: accent hairline and soft halo, with the sweep — a
 * 105° band (transparent 15 %, accent at 18 % strength at 48 %, transparent
 * 80 %) crossing from one width left to one width right during the first
 * 35.9 % of the 7.8 s cycle. Reduced motion leaves the band centred at .5.
 */
export function TimelineSweep({
  live = true,
  radius = 0,
  style,
  children,
  testID,
}: {
  readonly live?: boolean;
  readonly radius?: number;
  readonly style?: ViewStyle;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { animate, reducedMotion, clock } = useMotif(live);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const id = `${svgIdPrefix(useId())}sweep`;
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width !== size.width || height !== size.height) setSize({ width, height });
  };
  const band =
    live && size.width > 0 ? (
      <Svg width={size.width} height={size.height}>
        <Defs>
          <LinearGradient
            id={id}
            gradientUnits="userSpaceOnUse"
            {...gradientLine(size.width, size.height, 105)}
          >
            <Stop offset={0.15} stopColor={colors.accent} stopOpacity={0} />
            <Stop offset={0.48} stopColor={colors.accent} stopOpacity={0.18} />
            <Stop offset={0.8} stopColor={colors.accent} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width={size.width} height={size.height} fill={`url(#${id})`} />
      </Svg>
    ) : null;

  return (
    <View
      onLayout={onLayout}
      testID={testID}
      style={[
        style,
        { borderRadius: radius, overflow: "hidden" },
        live && {
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 0,
              blurRadius: 0,
              spreadDistance: 1,
              inset: true,
              color: fade(colors.accent, 0.22),
            },
            { offsetX: 0, offsetY: 0, blurRadius: 16, color: fade(colors.accent, 0.08) },
          ],
        },
      ]}
    >
      {band && animate ? (
        <MovingSweep locked={clock.locked} width={size.width}>
          {band}
        </MovingSweep>
      ) : band ? (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            reducedMotion ? { opacity: 0.5 } : { transform: [{ translateX: -size.width }] },
          ]}
          testID={testID && `${testID}.band`}
        >
          {band}
        </View>
      ) : null}
      {children}
    </View>
  );
}
