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

/**
 * Compact Settings shows no FAB: its pages hold their own actions, which the FAB covered. Floating
 * navigation keeps it, as New thread is its row's own button and its insets clear the whole row.
 */
export function androidSettingsHidesFab(input: {
  readonly compactSettings: boolean;
  readonly floatingTabs: boolean;
}): boolean {
  return input.compactSettings && !input.floatingTabs;
}

/**
 * How the Android workspace frames a page: the FAB's layout, its own clearance, the bottom inset,
 * and which navigation draws. Compact Settings keeps the navigation under all of its pages, so its
 * content takes no bottom inset under bottom navigation, which already clears the system bar.
 */
export function androidWorkspaceChrome(input: {
  readonly compactSettings: boolean;
  readonly splitView: boolean;
  readonly workspacePage: boolean;
  readonly floatingTabs: boolean;
}) {
  // The FAB's layout and its clearance go together, as do the hidden FAB and the dropped inset:
  // both follow compact Settings under bottom navigation.
  const framed = input.compactSettings || (input.splitView && input.workspacePage);
  const settingsOverBottomNavigation = androidSettingsHidesFab({
    compactSettings: input.compactSettings,
    floatingTabs: input.floatingTabs,
  });
  return {
    fabLayout: framed,
    fabHidden: settingsOverBottomNavigation,
    reserveSafeAreaBottom: framed,
    contentBottomInset: settingsOverBottomNavigation ? "none" : "safe-area",
    navigation: input.floatingTabs && framed ? "floating" : input.compactSettings ? "bottom" : null,
    // Floating tabs span compact Settings; beside a split view's list they keep its pane's width.
    navigationFillsWidth: input.compactSettings,
  } as const;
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
