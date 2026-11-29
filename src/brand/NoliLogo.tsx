import {
  LOGO_BODY_PATH,
  LOGO_OLI_PATH,
  LOGO_TITTLE,
  LOGO_TRAIL,
  LOGO_TRAIL_DOTS,
  LOGO_VIEWBOX,
  type LogoCircle,
  type LogoVariant,
} from "@melonsmasher/noli-presentation/brand";
import Animated, { type SharedValue, useAnimatedProps } from "react-native-reanimated";
import { Circle, Path, Svg } from "react-native-svg";

import { useTheme } from "../ui/theme";
import { contrastRatio, over, requireColor } from "../ui/theme/color";
import { useMotif } from "./clock/BrandClock";
import { LOGO_WORKING_CYCLE_MS, trailOpacity } from "./motion";

/** Below this accent-on-background contrast the accent paints in the body colour (desktop `minAccentContrast`). */
export const MIN_ACCENT_CONTRAST = 2;

/** The accent colour the logo paints, or the body colour when the accent is too faint on `background`. */
export function logoAccentFill(
  body: string,
  accent: string,
  background: string,
  minContrast = MIN_ACCENT_CONTRAST,
): string {
  const bg = requireColor(background, "logo background");
  const shown = over(requireColor(accent, "logo accent"), bg);
  return contrastRatio(shown, bg) < minContrast ? body : accent;
}
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

function TrailDot({
  dot,
  delay,
  fill,
  time,
}: {
  readonly dot: LogoCircle;
  readonly delay: number;
  readonly fill: string;
  readonly time: SharedValue<number>;
}) {
  const props = useAnimatedProps(() => ({
    opacity: trailOpacity(time.value, LOGO_WORKING_CYCLE_MS, delay),
  }));
  return <AnimatedCircle cx={dot.cx} cy={dot.cy} r={dot.r} fill={fill} animatedProps={props} />;
}
export interface LogoProps {
  /** Any agent is running on any connected machine: the trail dots stream. */
  readonly working: boolean;
  /** Rendered height in points; the width follows the viewBox. */
  readonly height?: number;
  /** The surface behind the logo, for the contrast guard (default: the screen background). */
  readonly background?: string;
  readonly testID?: string;
}

function Logo({
  variant,
  working,
  height = 24,
  background,
  testID,
}: LogoProps & { readonly variant: LogoVariant }) {
  const { colors } = useTheme();
  const { animate, clock } = useMotif(working);
  const box = LOGO_VIEWBOX[variant];
  const accent = logoAccentFill(colors.logoBody, colors.logoAccent, background ?? colors.screen);
  const { near, far } = LOGO_TRAIL_DOTS;
  return (
    <Svg
      width={(height * box.w) / box.h}
      height={height}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      accessible
      accessibilityRole="image"
      accessibilityLabel={working ? "Noli, agents working" : "Noli"}
      testID={testID}
    >
      <Path
        fill={colors.logoBody}
        fillRule="evenodd"
        d={variant === "wordmark" ? LOGO_BODY_PATH + LOGO_OLI_PATH : LOGO_BODY_PATH}
      />
      {animate ? (
        <>
          <TrailDot dot={near} delay={LOGO_TRAIL.delay.near} fill={accent} time={clock.time} />
          <TrailDot dot={far} delay={LOGO_TRAIL.delay.far} fill={accent} time={clock.time} />
        </>
      ) : (
        <>
          <Circle cx={near.cx} cy={near.cy} r={near.r} fill={accent} />
          <Circle cx={far.cx} cy={far.cy} r={far.r} fill={accent} />
        </>
      )}
      {variant === "wordmark" ? (
        <Circle cx={LOGO_TITTLE.cx} cy={LOGO_TITTLE.cy} r={LOGO_TITTLE.r} fill={accent} />
      ) : null}
    </Svg>
  );
}

/** The πn mark with its two trail dots. */
export function NoliMark(props: LogoProps) {
  return <Logo variant="mark" {...props} />;
}

/** The Noli wordmark: πn + "oli", trail dots and the accent tittle. */
export function NoliWordmark(props: LogoProps) {
  return <Logo variant="wordmark" {...props} />;
}
