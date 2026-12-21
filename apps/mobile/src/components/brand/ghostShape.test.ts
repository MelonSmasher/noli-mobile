import { GHOST_BODY_PATH, GHOST_EYES } from "@noli/shared/brand/ghost";
import { describe, expect, it } from "vite-plus/test";

import { GHOST_DECORATION, ghostShape } from "./ghostShape";

describe("the ghost's shape", () => {
  it("strokes the body with round caps and joins, unfilled, and fills two eyes", () => {
    const shape = ghostShape("#123456", 1.5);
    expect(shape.body).toEqual({
      d: GHOST_BODY_PATH,
      fill: "none",
      stroke: "#123456",
      strokeWidth: 1.5,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    });
    expect(GHOST_EYES).toHaveLength(2);
    expect(shape.eyes).toEqual(
      GHOST_EYES.map((eye) => ({ cx: eye.cx, cy: eye.cy, r: eye.r, fill: "#123456" })),
    );
  });

  it("is hidden from accessibility, with its descendants", () => {
    expect(GHOST_DECORATION).toEqual({
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
    });
  });
});
