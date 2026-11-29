import {
  ICON_VIEWBOX,
  ICONS,
  type IconName,
  PROVIDER_MARKS,
  type ProviderMarkName,
} from "@melonsmasher/noli-presentation/brand";
import { useId } from "react";
import { Svg } from "react-native-svg";

import { renderSvgNode, svgIdPrefix } from "./svg-node";

export type { IconName, ProviderMarkName };

/**
 * One Noli UI icon: 16×16, stroked 1.3 wide with round caps and joins in
 * `color`, unfilled unless the glyph fills itself. `name` is the package's
 * `IconName`, so an unknown name fails typecheck.
 */
export function NoliIcon({
  name,
  size = 16,
  color,
  testID,
}: {
  readonly name: IconName;
  readonly size?: number;
  readonly color: string;
  readonly testID?: string;
}) {
  const idPrefix = svgIdPrefix(useId());
  return (
    <Svg
      width={size}
      height={size}
      viewBox={ICON_VIEWBOX}
      color={color}
      fill="none"
      stroke={color}
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      testID={testID}
    >
      {ICONS[name].map((node, index) => renderSvgNode(node, { idPrefix }, index))}
    </Svg>
  );
}

/**
 * A provider or agent mark in one colour. Desktop paints these as CSS masks,
 * so the artwork's own fills only shape the alpha; this paints every visible
 * fill in `color` and keeps mask luminance (Kimi's cut-out) intact.
 */
export function ProviderMark({
  name,
  size = 16,
  color,
  testID,
}: {
  readonly name: ProviderMarkName;
  readonly size?: number;
  readonly color: string;
  readonly testID?: string;
}) {
  const idPrefix = svgIdPrefix(useId());
  const mark = PROVIDER_MARKS[name];
  return (
    <Svg
      width={size}
      height={size}
      viewBox={mark.attrs.viewBox}
      color={color}
      fill={color}
      testID={testID}
    >
      {renderSvgNode(mark, { idPrefix, monochrome: color })}
    </Svg>
  );
}
