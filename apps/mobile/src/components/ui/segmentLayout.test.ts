import { describe, expect, it } from "vite-plus/test";

import { computeSegmentWidths, segmentsWrap } from "./segmentLayout";

describe("computeSegmentWidths", () => {
  it("shares the track equally when every label fits a share", () => {
    expect(computeSegmentWidths(300, 3, [60, 80, 90])).toEqual([100, 100, 100]);
  });

  it("gives a long label its width and spreads the slack", () => {
    expect(computeSegmentWidths(300, 3, [40, 160, 40])).toEqual([60, 180, 60]);
  });

  it("shrinks every label in proportion when they overflow", () => {
    expect(computeSegmentWidths(200, 2, [100, 300])).toEqual([50, 150]);
  });

  it("shares equally until every label is measured", () => {
    expect(computeSegmentWidths(300, 3, null)).toEqual([100, 100, 100]);
  });
});

describe("segmentsWrap", () => {
  it("keeps one row while the labels fit", () => {
    expect(segmentsWrap(300, [80, 90, 100])).toBe(false);
  });

  it("keeps one row when the labels shrink to no less than 60%", () => {
    // Text 3 × 100 = 300 shrinks into 300 − 48 = 252: 84%.
    expect(segmentsWrap(300, [116, 116, 116])).toBe(false);
    // Text 3 × 140 = 420 into 252: exactly 60%.
    expect(segmentsWrap(300, [156, 156, 156])).toBe(false);
  });

  it("wraps when one row would shrink the labels below 60%", () => {
    // Text 3 × 150 = 450 into 252: 56%.
    expect(segmentsWrap(300, [166, 166, 166])).toBe(true);
  });

  it("keeps one row until it is measured and laid out", () => {
    expect(segmentsWrap(300, null)).toBe(false);
    expect(segmentsWrap(0, [500, 500])).toBe(false);
  });
});
