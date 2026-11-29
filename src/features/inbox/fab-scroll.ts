/** Where the Android new-thread button's label last changed, and whether it shows. */
export interface FabScrollState {
  /** Scroll offset the current direction started from. */
  readonly anchor: number;
  readonly expanded: boolean;
}

export const FAB_EXPANDED: FabScrollState = { anchor: 0, expanded: true };

/** Within this distance of the top the label always shows. */
const TOP = 8;
/** Scrolling this far against the current state flips it; less is jitter. */
const FLIP = 12;

/**
 * T3 `fab-scroll.ts`: scrolling down folds the extended button to its icon,
 * scrolling up unfolds it, and the top of the list always shows the label.
 * Overscroll (pull to refresh, the bounce past the end) is clamped away, and
 * small reversals are ignored.
 */
export function updateFabScroll(
  state: FabScrollState,
  offset: number,
  maxOffset: number,
): FabScrollState {
  const y = Math.max(0, Math.min(offset, Math.max(0, maxOffset)));
  if (y <= TOP) return { anchor: y, expanded: true };
  const anchor = state.expanded ? Math.min(state.anchor, y) : Math.max(state.anchor, y);
  if (Math.abs(y - anchor) >= FLIP) return { anchor: y, expanded: !state.expanded };
  return { anchor, expanded: state.expanded };
}
