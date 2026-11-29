import { sheetTopInset } from "./Screen";

describe("sheetTopInset", () => {
  it.each([
    // An iOS form sheet starts below the status bar.
    ["ios", "sheet", 0],
    // An iOS full-screen modal covers it, so its title row must clear it.
    ["ios", "fullScreen", 59],
    // Android cards and modals are edge-to-edge, under the status bar.
    ["android", "sheet", 59],
    ["android", "fullScreen", 59],
  ] as const)("%s %s clears %d pt of a 59 pt status bar", (platform, presentation, expected) => {
    expect(sheetTopInset(platform, presentation, 59)).toBe(expected);
  });
});
