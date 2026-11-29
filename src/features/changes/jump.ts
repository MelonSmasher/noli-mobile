/** What a jump reads from LegendList's state. */
export interface JumpListState {
  /** Current scroll offset, header included. */
  readonly scroll: number;
  readonly isAtEnd: boolean;
  /** The row's index now; rows inserted above it (diffs arriving) move it. */
  indexByKey(key: string): number | undefined;
  /** The row's offset among the rows, not counting the list header above them. */
  positionAtIndex(index: number): number;
}

/** The part of LegendList's handle a jump needs, plus where the rows start. */
export interface JumpList {
  scrollToIndex(params: {
    index: number;
    animated?: boolean;
    viewPosition?: number;
  }): Promise<void>;
  getState(): JumpListState;
  /**
   * Height of everything above the first row (the list header): LegendList's
   * `positionAtIndex` leaves it out while `scroll` and `scrollToIndex` count it.
   */
  startOffset(): number;
}

/** How a jump ended. Only a timeout is worth telling the user about. */
export type JumpOutcome = "landed" | "timeout" | "cancelled" | "missing";

/** How long the header must stay put under the list's top before the jump lets go. */
export const JUMP_SETTLE_MS = 600;
/** The longest a jump keeps correcting before it reports a timeout. */
export const JUMP_MAX_MS = 6_000;
/** How far off (pt) still counts as on the header. */
const TOLERANCE = 2;

export interface JumpClock {
  now(): number;
  frame(): Promise<void>;
}

/**
 * Scrolls the row with `key` (a file's header) to the top and keeps it there
 * until the list settles.
 *
 * Evidence from the iOS 27 simulator (Changes stress screen): on a settled
 * list LegendList lands even a far, unrendered row in one or two
 * scrollToIndex calls. What broke on a fresh open was the target moving
 * under the jump: the diffs of files above it were still arriving, each one
 * inserting hundreds of rows above the header. So the row is looked up by
 * key on every pass, and the jump keeps scrolling until the header's index
 * and position have held for JUMP_SETTLE_MS with the list on it (or at the
 * end, for a file near the bottom) and the jump's own few diff requests have
 * arrived: the simulator showed a jump settling at the end of a short list a
 * moment before its neighbour's diff pushed the file down. The screen anchors the target with
 * LegendList's maintainVisibleContentPosition, so diffs loading or being
 * evicted above it after that keep it where it is. Positions are compared in
 * the scroll's coordinates, list header included. It stops when `isCurrent`
 * turns false (the user took over, another jump started, the screen went
 * away) and reports a timeout after JUMP_MAX_MS.
 */
export async function landOnKey(
  list: JumpList,
  key: string,
  clock: JumpClock,
  isCurrent: () => boolean = () => true,
  /** The jump's own diff requests (the target and its neighbours) are still loading. */
  busy: () => boolean = () => false,
): Promise<JumpOutcome> {
  const started = clock.now();
  let held = null as { index: number; target: number; since: number } | null;
  while (clock.now() - started < JUMP_MAX_MS) {
    if (!isCurrent()) return "cancelled";
    const state = list.getState();
    const index = state.indexByKey(key);
    if (index === undefined) return "missing";
    const target = state.positionAtIndex(index) + list.startOffset();
    const onIt =
      Math.abs(state.scroll - target) <= TOLERANCE || (state.isAtEnd && state.scroll < target);
    if (onIt && held?.index === index && Math.abs(held.target - target) <= TOLERANCE) {
      if (!busy() && clock.now() - held.since >= JUMP_SETTLE_MS) return "landed";
    } else {
      held = onIt ? { index, target, since: clock.now() } : null;
      if (!onIt) await list.scrollToIndex({ index, animated: false, viewPosition: 0 });
    }
    await clock.frame();
  }
  return isCurrent() ? "timeout" : "cancelled";
}

/**
 * Not in any list, so asking LegendList to scroll to it does nothing, but the
 * request supersedes any scroll the list has queued (its scroll requests are
 * one-at-a-time: a new one drops the pending one before it runs).
 */
export const NO_SCROLL = Symbol("no-scroll");

/** Frames from the host's animation scheduler. */
export const FRAME_CLOCK: JumpClock = {
  now: () => Date.now(),
  frame: () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    requestAnimationFrame(() => resolve());
    return promise;
  },
};
