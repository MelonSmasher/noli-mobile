import { BRAILLE_CELL, BRAILLE_DOTS } from "@melonsmasher/noli-presentation/brand";
import type { ReactNode } from "react";
import { View } from "react-native";
import Animated, { type SharedValue, useAnimatedProps } from "react-native-reanimated";
import { Circle, G, Svg } from "react-native-svg";

import { useTheme } from "../ui/theme";
import { useMotif } from "./clock/BrandClock";
import { NoliIcon } from "./NoliIcon";
import { CURSOR_MASK, SPINNER_MASKS } from "./motion";

/**
 * Braille patterns drawn as round dots on the package's `BRAILLE_CELL`
 * (viewBox 0 0 10 18), independent of fonts: the spinner, OmpProgress, the
 * streaming cursor and TaskGlyph all use it.
 */

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** Optional overrides for a halo layer drawn under the dots. */
interface DotLayer {
  /** Radius instead of the cell's dot radius. */
  readonly radius?: number;
  readonly fill?: string;
}

/** Static dots: every slot in `mask` (bit i = `BRAILLE_DOTS[i]`). */
export function StaticDots({ mask, radius, fill }: { readonly mask: number } & DotLayer) {
  return (
    <>
      {BRAILLE_DOTS.map((dot, slot) =>
        mask & (1 << slot) ? (
          <Circle
            key={dot.dot}
            cx={dot.cx}
            cy={dot.cy}
            r={radius ?? dot.r}
            // An explicit `fill={undefined}` paints black in react-native-svg; omit it to inherit.
            {...(fill === undefined ? null : { fill })}
            testID={radius === undefined ? `dot-${slot}` : undefined}
          />
        ) : null,
      )}
    </>
  );
}

function FrameDot({
  slot,
  masks,
  frame,
  radius,
  fill,
}: {
  readonly slot: number;
  readonly masks: readonly number[];
  readonly frame: SharedValue<number>;
} & DotLayer) {
  const dot = BRAILLE_DOTS[slot]!;
  const props = useAnimatedProps(() => ({
    opacity: (masks[frame.value]! >> slot) & 1 ? 1 : 0,
  }));
  return (
    <AnimatedCircle
      cx={dot.cx}
      cy={dot.cy}
      r={radius ?? dot.r}
      {...(fill === undefined ? null : { fill })}
      animatedProps={props}
    />
  );
}

/** Dots that step through `masks` with the clock frame index `frame`. */
export function FrameDots({
  masks,
  frame,
  radius,
  fill,
}: {
  readonly masks: readonly number[];
  readonly frame: SharedValue<number>;
} & DotLayer) {
  const used = masks.reduce((all, mask) => all | mask, 0);
  return (
    <>
      {BRAILLE_DOTS.map((dot, slot) =>
        used & (1 << slot) ? (
          <FrameDot
            key={dot.dot}
            slot={slot}
            masks={masks}
            frame={frame}
            radius={radius}
            fill={fill}
          />
        ) : null,
      )}
    </>
  );
}

/** Blink frames indexed by the clock's cursor value: hidden, shown. */
const CURSOR_MASKS = [0, CURSOR_MASK] as const;

const CELL_ASPECT = BRAILLE_CELL.width / BRAILLE_CELL.height;

/** A braille cell `height` tall (one em), centred in a `boxWidth`×`boxHeight` box. */
function Cell({
  height,
  boxWidth,
  boxHeight,
  color,
  children,
  testID,
}: {
  readonly height: number;
  readonly boxWidth: number;
  readonly boxHeight: number;
  readonly color: string;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  return (
    <View
      style={{ width: boxWidth, height: boxHeight, alignItems: "center", justifyContent: "center" }}
      testID={testID}
    >
      <Svg width={height * CELL_ASPECT} height={height} viewBox={BRAILLE_CELL.viewBox}>
        <G fill={color}>{children}</G>
      </Svg>
    </View>
  );
}

const SPINNER_SIZES = {
  md: { box: [12, 16], em: 16 },
  sm: { box: [10, 14], em: 14 },
} as const;

/**
 * The braille dot spinner: OMP's ten frames at 80 ms each. Reduced motion
 * (and a paused clock) shows the first frame. `size` is one of the named
 * steps, or a number of points: a cell that tall (one em) in a box as wide
 * as the `md` step's proportion.
 */
export function BrailleSpinner({
  size = "md",
  color,
  testID,
}: {
  readonly size?: keyof typeof SPINNER_SIZES | number;
  readonly color?: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { animate, clock } = useMotif();
  const { box, em } =
    typeof size === "number"
      ? { box: [(size * SPINNER_SIZES.md.box[0]) / SPINNER_SIZES.md.em, size], em: size }
      : SPINNER_SIZES[size];
  return (
    <Cell
      height={em}
      boxWidth={box[0]}
      boxHeight={box[1]}
      color={color ?? colors.accent}
      testID={testID}
    >
      {animate ? (
        <FrameDots masks={SPINNER_MASKS} frame={clock.spinner} />
      ) : (
        <StaticDots mask={SPINNER_MASKS[0]!} />
      )}
    </Cell>
  );
}

/**
 * OmpProgress: idle shows π in the accent; active steps the ten braille frames
 * at 100 ms each, 18 px. Reduced motion shows the first frame.
 */
export function OmpProgress({
  active,
  color,
  testID,
}: {
  readonly active: boolean;
  readonly color?: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { animate, clock } = useMotif(active);
  const tint = color ?? colors.accent;
  if (!active) {
    return (
      <View
        style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}
        testID={testID}
      >
        <NoliIcon name="pi" size={16} color={tint} />
      </View>
    );
  }
  return (
    <Cell height={18} boxWidth={18} boxHeight={18} color={tint} testID={testID}>
      {animate ? (
        <FrameDots masks={SPINNER_MASKS} frame={clock.omp} />
      ) : (
        <StaticDots mask={SPINNER_MASKS[0]!} />
      )}
    </Cell>
  );
}

/**
 * The dot-matrix streaming cursor: ⠇ in the accent at 18 px, blinking 1 s
 * step-end. An ended draft shows it still at opacity .85; reduced motion
 * shows it still and fully visible.
 */
export function StreamingCursor({
  ended = false,
  testID,
}: {
  readonly ended?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { animate, clock } = useMotif(!ended);
  return (
    <View style={{ opacity: ended ? 0.85 : 1 }} testID={testID}>
      <Cell height={18} boxWidth={18} boxHeight={18} color={colors.accent}>
        {animate ? (
          <FrameDots masks={CURSOR_MASKS} frame={clock.cursor} />
        ) : (
          <StaticDots mask={CURSOR_MASK} />
        )}
      </Cell>
    </View>
  );
}
