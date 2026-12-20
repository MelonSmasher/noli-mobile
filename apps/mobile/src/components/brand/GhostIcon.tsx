import { GHOST_SIZE } from "@noli/shared/brand/ghost";
import type { Icon, IconProps } from "@tabler/icons-react-native/types";
import { forwardRef } from "react";
import Svg, { Circle, Path } from "react-native-svg";

import { ghostShape } from "./ghostShape";

/**
 * Noli's sub-agent ghost as web draws it: the body stroked with round caps and joins, the eyes
 * filled. Shaped like a Tabler icon so `SymbolView` draws it by the name "ghost" on both platforms.
 */
export const GhostIcon: Icon = forwardRef<Svg, IconProps>(function GhostIcon(
  {
    color = "currentColor",
    size = 24,
    strokeWidth = 2,
    title: _title,
    children: _children,
    ...rest
  },
  ref,
) {
  const shape = ghostShape(color, strokeWidth);
  return (
    <Svg ref={ref} width={size} height={size} viewBox={`0 0 ${GHOST_SIZE} ${GHOST_SIZE}`} {...rest}>
      <Path {...shape.body} />
      {shape.eyes.map((eye) => (
        <Circle key={eye.cx} {...eye} />
      ))}
    </Svg>
  );
});
