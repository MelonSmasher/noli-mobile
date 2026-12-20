import type { ReactNode } from "react";

export function AndroidHomeFabLayout(props: {
  readonly onStartNewTask: () => void;
  readonly children?: ReactNode;
  readonly sidebar?: boolean;
  readonly paneWidth?: number;
  readonly disabled?: boolean;
  /** Keeps the layout (floating navigation's clearance) but shows no New thread FAB. */
  readonly fabHidden?: boolean;
  readonly reserveSafeAreaBottom?: boolean;
}) {
  return <>{props.children}</>;
}

/** Whether the New thread FAB shows over a pane (Android only). */
export function androidHomeFabActive(input: {
  readonly active: boolean;
  readonly fabHidden: boolean;
  readonly suppressed: boolean;
  readonly sidebar: boolean;
  readonly floatingTabs: boolean;
  readonly hasConnections: boolean;
}): boolean {
  return (
    input.active &&
    !input.fabHidden &&
    !input.suppressed &&
    (!input.sidebar || input.floatingTabs) &&
    input.hasConnections
  );
}

/**
 * The filter button stacks on the New thread FAB from this same origin so the two
 * cannot drift apart. In dp rather than a rem class so Material's 16dp margin does
 * not grow with the app's text size.
 */
export function androidHomeFabPosition(safeAreaBottom: number, sidebar: boolean | undefined) {
  return {
    right: 16,
    bottom: sidebar ? Math.max(safeAreaBottom, 12) + 6 : safeAreaBottom + 16,
  };
}
