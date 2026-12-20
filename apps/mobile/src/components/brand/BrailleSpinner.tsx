import { BRAILLE_CELL, BRAILLE_DOTS } from "@noli/shared/brand/braille";
import type { ColorValue } from "react-native";
import Animated, { useAnimatedProps, type SharedValue } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useGlyphColor } from "./BrailleGlyph";
import { brandClock } from "./clock";
import { SPINNER_DOT_OPACITY } from "./motion";
import { useMotif } from "./useMotif";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/**
 * Noli's trail spinner for work: a head dot walks the cell's eight dots with two fading dots
 * behind, swapped a frame at a time on the shared clock. `running` slows it to one cycle a second.
 * Off screen or under reduced motion it holds its first frame.
 */
export function BrailleSpinner(props: {
  readonly size?: number;
  readonly running?: boolean;
  /** False draws the still first frame, as a stopped indicator does. */
  readonly animating?: boolean;
  readonly tintColorClassName?: string;
  readonly color?: ColorValue;
}) {
  const { themeVariables } = useAppearancePreferences();
  const tint = useGlyphColor(props.tintColorClassName);
  const animate = useMotif(props.animating !== false);
  // Each dot reads only the frame it follows, so its mapper runs on a step, not every frame.
  const frame = props.running ? brandClock.runningSpinner : brandClock.spinner;
  const color = props.color ?? tint ?? themeVariables["--color-instrument-lit"];
  const height = props.size ?? BRAILLE_CELL.height;
  return (
    <Svg
      width={(height * BRAILLE_CELL.width) / BRAILLE_CELL.height}
      height={height}
      viewBox={BRAILLE_CELL.viewBox}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {BRAILLE_DOTS.map(({ dot, cx, cy, r }) => (
        <SpinnerDot
          key={dot}
          dot={dot}
          cx={cx}
          cy={cy}
          r={r}
          color={color}
          frame={frame}
          animate={animate}
        />
      ))}
    </Svg>
  );
}

function SpinnerDot(props: {
  readonly dot: number;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly color: ColorValue;
  readonly frame: SharedValue<number>;
  readonly animate: boolean;
}) {
  // A still dot has no animated props, so it costs nothing while another motif steps the clock.
  if (!props.animate) {
    return (
      <Circle
        cx={props.cx}
        cy={props.cy}
        r={props.r}
        fill={props.color}
        opacity={SPINNER_DOT_OPACITY[0]?.[props.dot] ?? 0}
      />
    );
  }
  return <SteppingDot {...props} />;
}

function SteppingDot(props: {
  readonly dot: number;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly color: ColorValue;
  readonly frame: SharedValue<number>;
}) {
  const { dot, frame } = props;
  const animatedProps = useAnimatedProps(() => ({
    opacity: SPINNER_DOT_OPACITY[frame.value]?.[dot] ?? 0,
  }));
  return (
    <AnimatedCircle
      cx={props.cx}
      cy={props.cy}
      r={props.r}
      fill={props.color}
      animatedProps={animatedProps}
    />
  );
}
