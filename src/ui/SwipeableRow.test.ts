import {
  FULL_SWIPE_DISTANCE,
  FullSwipeLatch,
  fullSwipeThreshold,
  trayOpacity,
} from "./SwipeableRow";

const ACTION_WIDTH = 76;

/**
 * Plays one swipe through the latch the way ReanimatedSwipeable reports it:
 * drag frames up to `dragTo`, release (WillOpen/WillClose), the spring's
 * frames from there to the tray width or back to 0, then onSwipeableOpen.
 * Returns whether the primary action ran and how often the armed haptic played.
 */
function swipe(actionCount: number, dragTo: number) {
  let arms = 0;
  const latch = new FullSwipeLatch(fullSwipeThreshold(actionCount), () => arms++);
  const tray = actionCount * ACTION_WIDTH;
  latch.dragStart();
  for (let x = 0; x <= dragTo; x += 4) latch.move(-x);
  latch.move(-dragTo);
  // ReanimatedSwipeable opens past half an action (rightThreshold).
  const opening = dragTo > ACTION_WIDTH / 2;
  latch.release(opening);
  const target = opening ? tray : 0;
  for (let step = 1; step <= 10; step++) latch.move(-(dragTo + ((target - dragTo) * step) / 10));
  const ran = opening && latch.opened();
  return { ran, arms };
}

describe("full swipe", () => {
  it.each([1, 2, 3])("with %i action(s), a partial swipe opens the tray only", (count) => {
    expect(swipe(count, count * ACTION_WIDTH - 10)).toEqual({ ran: false, arms: 0 });
  });

  it.each([1, 2, 3])("with %i action(s), a full swipe runs the primary action once", (count) => {
    expect(swipe(count, fullSwipeThreshold(count) + 20)).toEqual({ ran: true, arms: 1 });
  });

  it("is not disarmed by the spring back to a narrower tray (1 and 2 actions)", () => {
    // Released at 230 pt, the row settles at 76/152 pt, below the threshold.
    expect(swipe(1, 230).ran).toBe(true);
    expect(swipe(2, 230).ran).toBe(true);
  });

  it("is not armed by settling into a tray wider than FULL_SWIPE_DISTANCE (3 actions)", () => {
    // Three actions settle at 228 pt; a 200 pt release must not commit.
    expect(3 * ACTION_WIDTH).toBeGreaterThan(FULL_SWIPE_DISTANCE);
    expect(swipe(3, 200)).toEqual({ ran: false, arms: 0 });
  });

  it("does not commit when the finger drags back under the threshold before lifting", () => {
    let arms = 0;
    const latch = new FullSwipeLatch(fullSwipeThreshold(2), () => arms++);
    latch.dragStart();
    latch.move(-240);
    latch.move(-120);
    latch.release(true);
    latch.move(-152);
    expect(latch.opened()).toBe(false);
    expect(arms).toBe(1);
  });

  it("keeps an opened three-action tray outside the armed zone when dragged again", () => {
    let arms = 0;
    const latch = new FullSwipeLatch(fullSwipeThreshold(3), () => arms++);
    latch.dragStart();
    latch.move(-3 * ACTION_WIDTH);
    latch.release(true);
    expect(latch.opened()).toBe(false);
    expect(arms).toBe(0);
  });

  it("needs at least the T3 distance and 44 pt past the tray", () => {
    expect(fullSwipeThreshold(1)).toBe(FULL_SWIPE_DISTANCE);
    expect(fullSwipeThreshold(3)).toBe(3 * ACTION_WIDTH + 44);
  });
});

describe("tray visibility", () => {
  // A tapped row turns translucent; a tray drawn at rest showed through it.
  it("hides the tray while the row rests or springs past rest", () => {
    expect(trayOpacity(0)).toBe(0);
    expect(trayOpacity(3)).toBe(0);
  });

  it("fades the tray in over the first points of a swipe, then holds it", () => {
    expect(trayOpacity(-4)).toBeCloseTo(0.5);
    expect(trayOpacity(-8)).toBe(1);
    expect(trayOpacity(-ACTION_WIDTH * 3)).toBe(1);
  });
});
