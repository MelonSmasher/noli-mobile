import { type ReactNode, useCallback, useSyncExternalStore } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { MotionVisibility } from "./BrandClock";

/**
 * Which rows of a virtualized list are on screen, fed from the list's
 * viewability callback (LegendList `onViewableItemsChanged`). Rows read only
 * their own key, so a scroll re-renders just the rows that enter or leave.
 */
export class ViewabilityStore {
  private visible = new Set<string>();
  private readonly listeners = new Map<string, Set<() => void>>();

  /** Replaces the visible set; notifies rows whose visibility changed. */
  readonly update = (viewableKeys: Iterable<string>): void => {
    const next = new Set(viewableKeys);
    const changed: string[] = [];
    for (const key of next) if (!this.visible.has(key)) changed.push(key);
    for (const key of this.visible) if (!next.has(key)) changed.push(key);
    this.visible = next;
    for (const key of changed) for (const listener of this.listeners.get(key) ?? []) listener();
  };

  isVisible(key: string): boolean {
    return this.visible.has(key);
  }

  subscribe(key: string, listener: () => void): () => void {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(key);
    };
  }
}

/** A list row whose motifs pause while the row is off screen. */
export function ViewableRow({
  store,
  rowKey,
  children,
}: {
  readonly store: ViewabilityStore;
  readonly rowKey: string;
  readonly children: ReactNode;
}) {
  const subscribe = useCallback(
    (changed: () => void) => store.subscribe(rowKey, changed),
    [store, rowKey],
  );
  const visible = useSyncExternalStore(subscribe, () => store.isVisible(rowKey));
  return <MotionVisibility visible={visible}>{children}</MotionVisibility>;
}

/**
 * Viewability for the sections of a plain ScrollView (the brand gallery),
 * computed from each section's layout and the scroll position: a section is
 * visible while any part of it is inside the viewport. Feeds a
 * ViewabilityStore, so sections wrap their motifs in ViewableRow. Nothing is
 * visible until the ScrollView has reported its size.
 */
export class ScrollViewability {
  readonly store = new ViewabilityStore();
  private readonly sections = new Map<string, { readonly y: number; readonly height: number }>();
  private offset = 0;
  private viewport = 0;

  /** ScrollView `onLayout`: the viewport height. */
  readonly onLayout = (event: LayoutChangeEvent): void => {
    this.viewport = event.nativeEvent.layout.height;
    this.publish();
  };

  /** ScrollView `onScroll`: the content offset (negative under iOS's automatic insets). */
  readonly onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    this.offset = event.nativeEvent.contentOffset.y;
    this.viewport = event.nativeEvent.layoutMeasurement.height;
    this.publish();
  };

  /** A section's `onLayout`, its position in the scroll content. */
  readonly onSectionLayout = (key: string, event: LayoutChangeEvent): void => {
    const { y, height } = event.nativeEvent.layout;
    this.sections.set(key, { y, height });
    this.publish();
  };

  private publish(): void {
    const top = this.offset;
    const bottom = this.offset + this.viewport;
    const visible: string[] = [];
    for (const [key, { y, height }] of this.sections) {
      if (y < bottom && y + height > top) visible.push(key);
    }
    this.store.update(visible);
  }
}
