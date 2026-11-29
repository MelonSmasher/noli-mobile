import { FAB_EXPANDED, updateFabScroll } from "./fab-scroll";

// T3 `fab-scroll.test.ts`, the same cases.
describe("Android new-thread button on scroll", () => {
  it("folds scrolling down and unfolds scrolling up without returning to the top", () => {
    const folded = updateFabScroll(FAB_EXPANDED, 80, 500);
    expect(folded.expanded).toBe(false);
    const lower = updateFabScroll(folded, 180, 500);
    expect(lower.expanded).toBe(false);
    expect(updateFabScroll(lower, 160, 500).expanded).toBe(true);
  });

  it("accumulates travel but ignores jitter around a change of direction", () => {
    let state = updateFabScroll(FAB_EXPANDED, 10, 500);
    expect(state.expanded).toBe(true);
    state = updateFabScroll(state, 14, 500);
    expect(state.expanded).toBe(false);
    state = updateFabScroll(state, 100, 500);
    state = updateFabScroll(state, 95, 500);
    state = updateFabScroll(state, 98, 500);
    expect(state.expanded).toBe(false);
    expect(updateFabScroll(state, 88, 500).expanded).toBe(true);
  });

  it("neither unfolds on the bounce past the end nor folds on pull to refresh", () => {
    const bottom = updateFabScroll(FAB_EXPANDED, 500, 500);
    const bounce = updateFabScroll(bottom, 560, 500);
    expect(updateFabScroll(bounce, 500, 500).expanded).toBe(false);
    expect(updateFabScroll(FAB_EXPANDED, -50, 500)).toEqual(FAB_EXPANDED);
  });

  it("unfolds near the top and when a filter leaves a list too short to scroll", () => {
    const folded = updateFabScroll(FAB_EXPANDED, 80, 500);
    expect(updateFabScroll(folded, 5, 500).expanded).toBe(true);
    expect(updateFabScroll(folded, 80, -20)).toEqual(FAB_EXPANDED);
  });
});
