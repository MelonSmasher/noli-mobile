import {
  EFFORT_BRAIN_OFFSET,
  EFFORT_FILL,
  EFFORT_FILL_BOX,
  EFFORT_FOLDS_PATH,
  EFFORT_OUTLINE_PATH,
  EFFORT_RAINBOW_COLORS,
  EFFORT_RAINBOW_CYCLE,
  EFFORT_RAINBOW_RANK,
  EFFORT_RAINBOW_STOPS,
  EFFORT_SPARKLE_MIN_RANK,
  EFFORT_SPARKLES,
  EFFORT_VIEWBOX,
  type EffortRank,
  type EffortSparkle,
  effortRank,
} from "@melonsmasher/noli-presentation/brand";
import { useId } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { type SharedValue, useAnimatedProps } from "react-native-reanimated";
import { ClipPath, Defs, G, LinearGradient, Path, Rect, Stop, Svg } from "react-native-svg";

import { useTheme } from "../ui/theme";
import { useMotif } from "./clock/BrandClock";
import { colorMix } from "./paint";
import { rainbowColor, rainbowPosition, twinkle } from "./motion";
import { parsePolygon, scaledPolygonPath } from "./polygon";
import { svgIdPrefix } from "./svg-node";

/** The label desktop shows: "extra" for every rank-5 spelling, else the level as reported. */
export function effortLabel(level: string): string {
  return effortRank(level) === EFFORT_SPARKLE_MIN_RANK ? "extra" : level.toLowerCase();
}

/** Fill rectangle in brain coordinates for a rank: bottom-anchored, `height · fill` tall. */
export function effortFillRect(rank: EffortRank): { y: number; height: number } {
  const height = EFFORT_FILL_BOX.height * EFFORT_FILL[rank];
  return { y: EFFORT_FILL_BOX.bottom - height, height };
}

const SPARKLE_POLYGONS = EFFORT_SPARKLES.map((sparkle) => parsePolygon(sparkle.d));
const RAINBOW_LAYERS = [0, 1, 2, 3] as const;

/**
 * Max-rank gradient as four static layers. Every stop runs the same colour
 * cycle a quarter apart, so at any moment the gradient is a linear blend of
 * two neighbouring rotations (stop i showing colour k + i): layer
 * `index` under layer `index + 1` at opacity `fraction`. The fill's .7
 * opacity over the brain's base is baked into each layer's opaque stops, so
 * the blend is exact without group opacity.
 */
export function rainbowLayerOpacity(layer: number, index: number, fraction: number): number {
  "worklet";
  const next = (index + 1) % 4;
  if (next > index) {
    if (layer === index) return 1;
    return layer === next ? fraction : 0;
  }
  // index 3 → 0: layer 0 is below layer 3, so 0 is the opaque base and 3 fades out.
  if (layer === next) return 1;
  return layer === index ? 1 - fraction : 0;
}

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedPath = Animated.createAnimatedComponent(Path);

function RainbowLayer({
  layer,
  time,
  ...rect
}: {
  readonly layer: number;
  readonly time: SharedValue<number>;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: string;
}) {
  const props = useAnimatedProps(() => {
    const [index, fraction] = rainbowPosition(time.value, EFFORT_RAINBOW_CYCLE.durationMs, 0);
    return { opacity: rainbowLayerOpacity(layer, index, fraction) };
  });
  return <AnimatedRect {...rect} animatedProps={props} />;
}

function TwinklingSparkle({
  sparkle,
  index,
  rainbow,
  accent,
  time,
}: {
  readonly sparkle: EffortSparkle;
  readonly index: number;
  readonly rainbow: boolean;
  readonly accent: string;
  readonly time: SharedValue<number>;
}) {
  const polygon = SPARKLE_POLYGONS[index]!;
  const props = useAnimatedProps(() => {
    const [opacity, scale] = twinkle(time.value, sparkle.twinkleDelayMs);
    return {
      opacity,
      d: scaledPolygonPath(polygon, scale),
      fill: rainbow
        ? rainbowColor(time.value, EFFORT_RAINBOW_CYCLE.durationMs, sparkle.rainbowDelayMs)
        : accent,
    };
  });
  return <AnimatedPath d={sparkle.d} fill={accent} animatedProps={props} />;
}

const SIZES = { regular: [28, 24], compact: [24, 20] } as const;

/**
 * The thinking-effort brain (desktop `ThinkingEffort`): outline filled from
 * the bottom by rank, sparkles twinkling from "extra" (rank 5), and a cycling
 * rainbow fill and sparkles at "max" (rank 6). Reduced motion shows sparkles
 * still at full size, rainbow sparkles in fixed colours and a static gradient.
 */
export function EffortBrain({
  level,
  compact = false,
  testID,
}: {
  readonly level: string;
  readonly compact?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const rank = effortRank(level);
  const sparkles = rank >= EFFORT_SPARKLE_MIN_RANK;
  const rainbow = rank === EFFORT_RAINBOW_RANK;
  const { animate, clock } = useMotif(sparkles);
  const prefix = svgIdPrefix(useId());
  const [width, height] = SIZES[compact ? "compact" : "regular"];
  const { y, height: fillHeight } = effortFillRect(rank);
  const rect = { x: EFFORT_FILL_BOX.x, y, width: EFFORT_FILL_BOX.width, height: fillHeight };
  // Desktop ThinkingEffort fills with var(--panel-raised) in both appearances;
  // codeBackground is that palette entry (groupedSection is --panel in light).
  const base = colors.codeBackground;

  return (
    <View
      style={[styles.effort, compact && styles.compact]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`Thinking effort: ${effortLabel(level)}`}
      testID={testID}
    >
      <Svg width={width} height={height} viewBox={EFFORT_VIEWBOX}>
        <Defs>
          <ClipPath id={`${prefix}brain`}>
            <Path d={EFFORT_OUTLINE_PATH} />
          </ClipPath>
          {rainbow
            ? RAINBOW_LAYERS.map((layer) => (
                <LinearGradient
                  key={layer}
                  id={`${prefix}rainbow${layer}`}
                  x1="0"
                  y1="1"
                  x2="1"
                  y2="0"
                >
                  {EFFORT_RAINBOW_STOPS.map((stop, i) => (
                    <Stop
                      key={stop.offset}
                      // react-native-svg rejects ".35" (no leading zero) as an offset string.
                      offset={Number(stop.offset)}
                      stopColor={colorMix(
                        EFFORT_RAINBOW_COLORS[(layer + i) % 4]!,
                        EFFORT_FILL_BOX.rainbowOpacity,
                        base,
                      )}
                    />
                  ))}
                </LinearGradient>
              ))
            : null}
        </Defs>
        <G transform={`translate(${EFFORT_BRAIN_OFFSET.x} ${EFFORT_BRAIN_OFFSET.y})`}>
          <Path d={EFFORT_OUTLINE_PATH} fill={base} testID="effort.base" />
          {fillHeight > 0 ? (
            <G clipPath={`url(#${prefix}brain)`}>
              {!rainbow ? (
                <Rect {...rect} fill={colors.accent} testID="effort.fill" />
              ) : animate ? (
                RAINBOW_LAYERS.map((layer) => (
                  <RainbowLayer
                    key={layer}
                    layer={layer}
                    time={clock.time}
                    {...rect}
                    fill={`url(#${prefix}rainbow${layer})`}
                  />
                ))
              ) : (
                <Rect {...rect} fill={`url(#${prefix}rainbow0)`} testID="effort.fill" />
              )}
            </G>
          ) : null}
          <G fill="none" stroke={colors.text} strokeLinecap="round" strokeLinejoin="round">
            <Path d={EFFORT_OUTLINE_PATH} strokeWidth={1.1} />
            <Path d={EFFORT_FOLDS_PATH} strokeWidth={0.9} />
          </G>
        </G>
        {sparkles
          ? EFFORT_SPARKLES.map((sparkle, index) =>
              animate ? (
                <TwinklingSparkle
                  key={sparkle.name}
                  sparkle={sparkle}
                  index={index}
                  rainbow={rainbow}
                  accent={colors.accent}
                  time={clock.time}
                />
              ) : (
                <Path
                  key={sparkle.name}
                  d={sparkle.d}
                  fill={rainbow ? sparkle.stillColor : colors.accent}
                  testID={`effort.sparkle.${sparkle.name}`}
                />
              ),
            )
          : null}
      </Svg>
      {compact ? null : (
        <Text style={[styles.label, { color: colors.muted }]}>{effortLabel(level)}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  effort: { flexDirection: "row", alignItems: "center", gap: 7 },
  compact: { gap: 0 },
  label: { fontSize: 13, lineHeight: 16 },
});
