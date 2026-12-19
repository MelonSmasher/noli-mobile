/** A press this soon after a touch ends belongs to that touch. */
export const TOUCH_PRESS_WINDOW_MS = 250;

/**
 * The rocker's touch bookkeeping, shared by its pan callbacks and its press handler: where the
 * finger first touched, whether the touch dragged, and when it ended.
 */
export function createRockerTouch(now: () => number = Date.now) {
  let startX = 0;
  let dragged = false;
  let releasedAt = Number.NEGATIVE_INFINITY;
  return {
    begin(x: number) {
      startX = x;
      dragged = false;
    },
    start() {
      dragged = true;
    },
    /** How far the finger moved from where it first touched; the pan's own translation restarts. */
    displacement(x: number) {
      return x - startX;
    },
    endTouch() {
      releasedAt = now();
    },
    /**
     * True for the press that ends a drag, so it does not flip the switch back. A screen reader's
     * or keyboard's activation follows no touch, so it always counts.
     */
    consumeDrag() {
      const wasDrag = dragged;
      dragged = false;
      return wasDrag && now() - releasedAt < TOUCH_PRESS_WINDOW_MS;
    },
  };
}

/** The value a drag sets, by its direction (mirrored in RTL), or null when it changes nothing. */
export function rockerValueAfterDrag(on: boolean, displacementX: number, rtl: boolean) {
  if (displacementX === 0) return null;
  const next = rtl ? displacementX < 0 : displacementX > 0;
  return next === on ? null : next;
}
