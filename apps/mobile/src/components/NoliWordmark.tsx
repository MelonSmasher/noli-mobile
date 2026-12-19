import type { ColorValue } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);
const ThemedCircle = withUniwind(Circle);

// Noli's mark and wordmark: `noli/assets/prod/logo.svg` and `noli/assets/brand/noli-wordmark-*.svg`.
const MARK =
  "M34 36H55A21 21 0 0 1 76 57V72A4 4 0 0 0 80 76A6 6 0 0 1 80 88A16 16 0 0 1 64 72V57A9 9 0 0 0 55 48H40V82A6 6 0 0 1 28 82V42A6 6 0 0 1 34 36Z";
const LETTERS =
  "M126.5 34.5A27.5 27.5 0 1 1 126.5 89.5A27.5 27.5 0 1 1 126.5 34.5ZM126.5 46.5A15.5 15.5 0 1 0 126.5 77.5A15.5 15.5 0 1 0 126.5 46.5Z M171 22A6 6 0 0 1 183 22V82A6 6 0 0 1 171 82Z M202 42A6 6 0 0 1 214 42V82A6 6 0 0 1 202 82Z";
const MARK_DOTS = [
  { cx: 15.5, cy: 42, r: 6.48 },
  { cx: -2.5, cy: 42, r: 5.18 },
] as const;
const TITTLE = { cx: 208, cy: 22, r: 6.48 } as const;

type Tint = { readonly color?: ColorValue; readonly colorClassName?: string };

function tinted(tint: Tint) {
  return { color: tint.color, colorClassName: tint.colorClassName, fill: "currentColor" } as const;
}

/** "noli" with the mark's dots, which take the theme's accent unless one colour is asked for. */
export function NoliWordmark(
  props: Tint & { readonly height: number; readonly accentColorClassName?: string },
) {
  const aspectRatio = 226 / 78;
  const accent: Tint =
    props.color !== undefined
      ? { color: props.color }
      : { colorClassName: props.accentColorClassName ?? "accent-primary" };
  return (
    <Svg
      accessibilityLabel="Noli"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="-10 13 226 78"
    >
      <ThemedPath d={`${MARK} ${LETTERS}`} fillRule="evenodd" {...tinted(props)} />
      {[...MARK_DOTS, TITTLE].map((dot) => (
        <ThemedCircle key={`${dot.cx}`} {...dot} {...tinted(accent)} />
      ))}
    </Svg>
  );
}

/** The mark alone, in one colour, where the wordmark would be too wide (an icon slot). */
export function NoliMark(props: Tint & { readonly height: number }) {
  const box = { left: -7.68, top: 35.52, width: 93.68, height: 52.48 };
  return (
    <Svg
      accessibilityLabel="Noli"
      height={props.height}
      width={(props.height * box.width) / box.height}
      viewBox={`${box.left} ${box.top} ${box.width} ${box.height}`}
    >
      <ThemedPath d={MARK} {...tinted(props)} />
      {MARK_DOTS.map((dot) => (
        <ThemedCircle key={`${dot.cx}`} {...dot} {...tinted(props)} />
      ))}
    </Svg>
  );
}
