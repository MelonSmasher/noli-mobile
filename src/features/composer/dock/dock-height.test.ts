import { DOCKS_MIN, DOCKS_SHARE, docksMaxHeight } from "./dock-height";

describe("docks height", () => {
  it("takes a share of the screen above the keyboard", () => {
    // iPhone 14 Pro: 852 pt tall, 59 pt top inset, 336 pt keyboard.
    expect(docksMaxHeight(852, 0, 59)).toBe(Math.round((852 - 59) * DOCKS_SHARE));
    expect(docksMaxHeight(852, 336, 59)).toBe(Math.round((852 - 336 - 59) * DOCKS_SHARE));
  });

  it("shrinks when the keyboard opens, so the editor stays above it", () => {
    expect(docksMaxHeight(852, 336, 59)).toBeLessThan(docksMaxHeight(852, 0, 59));
  });

  it("keeps room for two rows on a cramped screen", () => {
    expect(docksMaxHeight(400, 300, 20)).toBe(DOCKS_MIN);
  });
});
