import { describe, expect, it } from "vite-plus/test";

import { computeSegmentWidths, segmentsWrap } from "./segmentLayout";

describe("computeSegmentWidths", () => {
  it("shares the track equally when every label fits a share", () => {
    expect(computeSegmentWidths(300, 3, [60, 80, 90])).toEqual([100, 100, 100]);
  });

  it("gives a long label its width and spreads the slack", () => {
    expect(computeSegmentWidths(300, 3, [40, 160, 40])).toEqual([60, 180, 60]);
  });

  it("shrinks every label's text by the same factor when they overflow, keeping the padding", () => {
    // Text 84 + 284 = 368 into 200 − 32 = 168.
    const widths = computeSegmentWidths(200, 2, [100, 300]);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(200);
    expect((widths[0]! - 16) / 84).toBeCloseTo(168 / 368);
    expect((widths[1]! - 16) / 284).toBeCloseTo(168 / 368);
  });

  it("never shrinks a short label more than the check allows", () => {
    // Text 24 + 244 = 268 into 300 − 32 = 268: one row, and both labels keep their full size.
    const widths = computeSegmentWidths(300, 2, [40, 260]);
    expect(segmentsWrap(300, [40, 260])).toBe(false);
    expect(widths[0]).toBeCloseTo(40);
    // Text 268 into 200 − 32 = 168 is 63%: one row, and the short label keeps 63% too.
    const squeezed = computeSegmentWidths(200, 2, [40, 260]);
    expect(segmentsWrap(200, [40, 260])).toBe(false);
    expect((squeezed[0]! - 16) / 24).toBeCloseTo(168 / 268);
  });

  it("shrinks uneven labels alike", () => {
    // Text 34 + 364 = 398 into 300 − 32 = 268: 67% each, where shares by whole width left 56%.
    const widths = computeSegmentWidths(300, 2, [50, 380]);
    expect((widths[0]! - 16) / 34).toBeCloseTo(268 / 398);
    expect((widths[1]! - 16) / 364).toBeCloseTo(268 / 398);
  });

  it("never gives a segment a negative width on a track narrower than the padding", () => {
    for (const width of computeSegmentWidths(20, 2, [40, 60])) expect(width).toBeGreaterThan(0);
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

  it("wraps when the track has no room past the padding", () => {
    expect(segmentsWrap(32, [40, 40])).toBe(true);
  });

  it("never wraps a lone segment", () => {
    expect(segmentsWrap(300, [900])).toBe(false);
  });
});
