import { describe, expect, it } from "vite-plus/test";

import { createRockerTouch, rockerValueAfterDrag, TOUCH_PRESS_WINDOW_MS } from "./rockerTouch";

function clock() {
  let time = 1_000;
  return { now: () => time, advance: (ms: number) => (time += ms) };
}

describe("the rocker's touch", () => {
  it("lets a tap through", () => {
    const time = clock();
    const touch = createRockerTouch(time.now);
    touch.begin(30);
    touch.endTouch();
    expect(touch.consumeDrag()).toBe(false);
  });

  it("sets aside the press that ends a drag, once", () => {
    const time = clock();
    const touch = createRockerTouch(time.now);
    touch.begin(10);
    touch.start();
    touch.endTouch();
    expect(touch.consumeDrag()).toBe(true);
    expect(touch.consumeDrag()).toBe(false);
  });

  it("lets a screen reader's activation through after a drag whose press was cancelled", () => {
    const time = clock();
    const touch = createRockerTouch(time.now);
    touch.begin(10);
    touch.start();
    touch.endTouch();
    time.advance(TOUCH_PRESS_WINDOW_MS + 1_000);
    expect(touch.consumeDrag()).toBe(false);
  });

  it("measures a drag from where the finger first touched", () => {
    const touch = createRockerTouch();
    touch.begin(40);
    expect(touch.displacement(55)).toBe(15);
    expect(touch.displacement(25)).toBe(-15);
  });
});

describe("a drag on the rocker", () => {
  it("turns it on to the right and off to the left", () => {
    expect(rockerValueAfterDrag(false, 12, false)).toBe(true);
    expect(rockerValueAfterDrag(true, -12, false)).toBe(false);
  });

  it("changes nothing toward the side it is already on, or without moving", () => {
    expect(rockerValueAfterDrag(true, 12, false)).toBeNull();
    expect(rockerValueAfterDrag(false, -12, false)).toBeNull();
    expect(rockerValueAfterDrag(false, 0, false)).toBeNull();
  });

  it("is mirrored in RTL", () => {
    expect(rockerValueAfterDrag(false, -12, true)).toBe(true);
    expect(rockerValueAfterDrag(true, 12, true)).toBe(false);
  });
});
