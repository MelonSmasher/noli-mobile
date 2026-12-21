import {
  BRAILLE_CELL,
  BRAILLE_DOTS,
  ICON_DOT_RADIUS,
  brailleDots,
} from "@noli/shared/brand/braille";
import { IDLE_PAIR } from "@noli/shared/brand/glyphs";
import type { ReactNode } from "react";
import Animated, { useAnimatedProps } from "react-native-reanimated";
import Svg, { Circle, G } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { brandClock } from "./clock";
import { useMotif } from "./useMotif";

const AnimatedG = Animated.createAnimatedComponent(G);

const HALO_RADIUS = ICON_DOT_RADIUS * 1.9;
/** Cell units the halo reaches past the 10×18 cell: the canvas grows by this, the layout doesn't. */
const HALO_BLEED = Math.ceil(HALO_RADIUS - Math.min(BRAILLE_CELL.columns[0], BRAILLE_CELL.rows[0]));

/** A tint class (`accent-*` as SymbolView takes it, or `text-*`) as a colour. */
export function useGlyphColor(tintColorClassName: string | undefined): string | undefined {
  const style = useResolveClassNames(tintColorClassName ?? "") as {
    readonly accentColor?: string;
    readonly color?: string;
  };
  return style.accentColor ?? style.color;
}

export interface BrailleGlyphProps {
  /** One Unicode braille pattern (U+2800-U+28FF), drawn as dots, never from a font. */
  readonly pattern: string;
  /** Height in points; the cell is 10×18, so the width follows. */
  readonly size?: number;
  readonly tintColorClassName?: string;
  readonly color?: string;
  /** Draw the cell's other dots faintly (decoration only). */
  readonly unlit?: boolean;
  /** The static glow under lit dots for unread or held states, scaled by the theme's glow. */
  readonly halo?: boolean;
  /** Pulse on the attention clock while on screen (approval, a question). */
  readonly held?: boolean;
}

/**
 * One braille pattern as dots in the lit colour (noli/docs/internals/11_design-language.md,
 * principle 1). The glyph is decoration for screen readers: its parent names the state.
 */
export function BrailleGlyph(props: BrailleGlyphProps) {
  const { themeVariables } = useAppearancePreferences();
  const tint = useGlyphColor(props.tintColorClassName);
  const color = props.color ?? tint ?? themeVariables["--color-instrument-lit"];
  const height = props.size ?? BRAILLE_CELL.height;
  const lit = brailleDots(props.pattern);
  const litDots = new Set(lit.map(({ dot }) => dot));
  const glow = Number(themeVariables["--glow"] ?? 0);
  // A halo draws past the cell's edge, which would clip it flat: widen the canvas, not the layout.
  const bleed = props.halo && glow > 0 ? HALO_BLEED : 0;
  const unit = height / BRAILLE_CELL.height;
  return (
    <Svg
      width={unit * (BRAILLE_CELL.width + 2 * bleed)}
      height={unit * (BRAILLE_CELL.height + 2 * bleed)}
      viewBox={`${-bleed} ${-bleed} ${BRAILLE_CELL.width + 2 * bleed} ${BRAILLE_CELL.height + 2 * bleed}`}
      style={bleed > 0 ? { margin: -unit * bleed } : undefined}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {props.unlit
        ? BRAILLE_DOTS.filter(({ dot }) => !litDots.has(dot)).map(({ dot, cx, cy }) => (
            <Circle
              key={`u${dot}`}
              cx={cx}
              cy={cy}
              r={ICON_DOT_RADIUS}
              fill={themeVariables["--color-instrument-unlit"]}
            />
          ))
        : null}
      <LitDots held={Boolean(props.held)}>
        {props.halo && glow > 0
          ? lit.map(({ dot, cx, cy }) => (
              <Circle
                key={`h${dot}`}
                cx={cx}
                cy={cy}
                r={HALO_RADIUS}
                fill={color}
                opacity={glow * 0.3}
              />
            ))
          : null}
        {lit.map(({ dot, cx, cy }) => (
          <Circle key={dot} cx={cx} cy={cy} r={ICON_DOT_RADIUS} fill={color} />
        ))}
      </LitDots>
    </Svg>
  );
}

/** The lit dots: static, or pulsing on the attention clock while held and on screen. */
function LitDots(props: { readonly held: boolean; readonly children: ReactNode }) {
  return props.held ? <HeldDots>{props.children}</HeldDots> : <G>{props.children}</G>;
}

function HeldDots(props: { readonly children: ReactNode }) {
  // Still (off screen, reduced motion) it has no animated props, so it costs nothing.
  return useMotif() ? <PulsingDots>{props.children}</PulsingDots> : <G>{props.children}</G>;
}

function PulsingDots(props: { readonly children: ReactNode }) {
  // Reads only the held beat, so the mapper runs on a beat, not every frame.
  const held = brandClock.held;
  const animatedProps = useAnimatedProps(() => ({ opacity: held.value }));
  return <AnimatedG animatedProps={animatedProps}>{props.children}</AnimatedG>;
}

/** At rest: the wordmark's two trail dots, the far one smaller and dimmer. */
export function IdlePair(props: {
  readonly size?: number;
  readonly tintColorClassName?: string;
  readonly color?: string;
}) {
  const { themeVariables } = useAppearancePreferences();
  const tint = useGlyphColor(props.tintColorClassName);
  const color = props.color ?? tint ?? themeVariables["--color-instrument-dim"];
  const height = props.size ?? BRAILLE_CELL.height;
  return (
    <Svg
      width={(height * BRAILLE_CELL.width) / BRAILLE_CELL.height}
      height={height}
      viewBox={BRAILLE_CELL.viewBox}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {IDLE_PAIR.map(({ dot, opacity, scale }) => {
        const { cx, cy } = BRAILLE_DOTS.find((entry) => entry.dot === dot)!;
        return (
          <Circle
            key={dot}
            cx={cx}
            cy={cy}
            r={ICON_DOT_RADIUS * scale}
            opacity={opacity}
            fill={color}
          />
        );
      })}
    </Svg>
  );
}
