import { describe, expect, it } from "vite-plus/test";

import { modeCardColumns } from "./modeCardColumns";

describe("the appearance mode cards", () => {
  it("go two by two once a card would get under 80pt at the label's text scale", () => {
    // 4 × 80 + 3 gaps of 8.
    expect(modeCardColumns(344, 1)).toBe(4);
    expect(modeCardColumns(343.5, 1)).toBe(2);
    // A 360dp phone's row, inside 20pt page padding.
    expect(modeCardColumns(320, 1)).toBe(2);
    // A 411dp phone's row, unless its text is larger.
    expect(modeCardColumns(371, 1)).toBe(4);
    expect(modeCardColumns(371, 1.3)).toBe(2);
    // Smaller text never squeezes the cards below their least width.
    expect(modeCardColumns(343.5, 0.85)).toBe(2);
  });
});
