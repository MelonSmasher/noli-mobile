import { GHOST_BODY_PATH, GHOST_EYES } from "@noli/shared/brand/ghost";

/** The ghost is decoration, moving or still: its parent names it. */
export const GHOST_DECORATION = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

/** The ghost as web draws it: the body stroked with round caps and joins, the eyes filled. */
export function ghostShape<Color, Width>(color: Color, strokeWidth: Width) {
  return {
    body: {
      d: GHOST_BODY_PATH,
      fill: "none",
      stroke: color,
      strokeWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    },
    eyes: GHOST_EYES.map((eye) => ({ cx: eye.cx, cy: eye.cy, r: eye.r, fill: color })),
  } as const;
}
