import type { TodoStatus } from "@melonsmasher/noli-contracts";
import { BRAILLE_CELL } from "@melonsmasher/noli-presentation/brand";
import { type ReactNode, useId } from "react";
import { View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { Defs, G, RadialGradient, Stop, Svg } from "react-native-svg";

import { FrameDots, StaticDots } from "./Braille";
import { useTheme } from "../ui/theme";
import { useMotif } from "./clock/BrandClock";
import { ALL_DOTS_MASK, dotMask, pingPong, TASK_BLOCKED_PULSE, TASK_GLYPH_MASKS } from "./motion";
import { svgIdPrefix } from "./svg-node";

/** Blocked lights dots 2, 3, 5, 6 (⠶); abandoned lights dots 2 and 5 (⠒). */
export const TASK_BLOCKED_MASK = dotMask("⠶");
export const TASK_ABANDONED_MASK = dotMask("⠒");

/** The in-progress glow: a 3 px halo at 45 % of the accent around each lit dot. */
const GLOW_PX = 3;
const GLOW_ALPHA = 0.45;

/** Blocked: opacity 1 → .35 → 1 over 1.6 s on the shared clock. Mounted only while animating. */
function BlockedPulse({
  time,
  children,
}: {
  readonly time: SharedValue<number>;
  readonly children: ReactNode;
}) {
  const style = useAnimatedStyle(() => ({
    opacity: pingPong(time.value, TASK_BLOCKED_PULSE.durationMs, 1, TASK_BLOCKED_PULSE.low),
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/**
 * The 8-dot task meter (desktop `TaskGlyph`): one 10×18 braille cell per
 * task. Pending is the full cell at .4, completed the full cell in ok,
 * blocked four dots in warn pulsing to .35 over 1.6 s, abandoned two dots at
 * .55, and in progress the accent equalizer (⣰⣼⣶⣧⣆⣤, 120 ms frames) with a
 * glow. Reduced motion stops the pulse and the equalizer.
 */
export function TaskGlyph({
  status,
  label,
  testID,
}: {
  readonly status: TodoStatus;
  readonly label?: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { animate, clock } = useMotif(status === "in_progress" || status === "blocked");
  const glowId = `${svgIdPrefix(useId())}glow`;

  const look = {
    pending: { color: colors.faint, opacity: 0.4, mask: ALL_DOTS_MASK },
    completed: { color: colors.ok, opacity: 1, mask: ALL_DOTS_MASK },
    blocked: { color: colors.warn, opacity: 1, mask: TASK_BLOCKED_MASK },
    abandoned: { color: colors.faint, opacity: 0.55, mask: TASK_ABANDONED_MASK },
    in_progress: { color: colors.accent, opacity: 1, mask: TASK_GLYPH_MASKS[0]! },
  }[status];

  // The glow overflows the cell by GLOW_PX on each side; the layout box stays 10×18.
  const pad = status === "in_progress" ? GLOW_PX : 0;
  const glowRadius = BRAILLE_CELL.radius + GLOW_PX;
  const glowFill = `url(#${glowId})`;
  let dots: ReactNode;
  if (status !== "in_progress") {
    dots = <StaticDots mask={look.mask} />;
  } else if (animate) {
    dots = (
      <>
        <FrameDots
          masks={TASK_GLYPH_MASKS}
          frame={clock.task}
          radius={glowRadius}
          fill={glowFill}
        />
        <FrameDots masks={TASK_GLYPH_MASKS} frame={clock.task} fill={look.color} />
      </>
    );
  } else {
    dots = (
      <>
        <StaticDots mask={look.mask} radius={glowRadius} fill={glowFill} />
        <StaticDots mask={look.mask} fill={look.color} />
      </>
    );
  }

  const drawing = (
    <Svg
      width={BRAILLE_CELL.width + pad * 2}
      height={BRAILLE_CELL.height + pad * 2}
      viewBox={`${-pad} ${-pad} ${BRAILLE_CELL.width + pad * 2} ${BRAILLE_CELL.height + pad * 2}`}
    >
      {status === "in_progress" ? (
        <Defs>
          <RadialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <Stop
              offset={BRAILLE_CELL.radius / glowRadius}
              stopColor={look.color}
              stopOpacity={GLOW_ALPHA}
            />
            <Stop offset={1} stopColor={look.color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
      ) : null}
      <G fill={look.color}>{dots}</G>
    </Svg>
  );

  return (
    <View
      style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}
      accessible={label !== undefined}
      accessibilityRole={label ? "image" : undefined}
      accessibilityLabel={label}
      importantForAccessibility={label ? "yes" : "no-hide-descendants"}
      testID={testID}
    >
      <View style={{ opacity: look.opacity, margin: -pad }} testID={testID && `${testID}.cell`}>
        {animate && status === "blocked" ? (
          <BlockedPulse time={clock.time}>{drawing}</BlockedPulse>
        ) : (
          drawing
        )}
      </View>
    </View>
  );
}
