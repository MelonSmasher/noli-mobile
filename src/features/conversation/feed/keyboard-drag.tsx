import { useId, useMemo, useState, type ReactNode } from "react";
import { Platform, StyleSheet, type ScrollViewProps } from "react-native";
import { KeyboardGestureArea } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** The composer docked under the timeline, which a drag down the timeline reaches first. */
export interface KeyboardDrag {
  /** The composer editor's `nativeID`: on iOS the keyboard grows by `offset` while it has focus. */
  readonly inputNativeID: string;
  /** How far the composer stands above the keyboard (pt). */
  readonly offset: number;
}

export interface ScreenKeyboardDrag {
  /** For the timeline (ConversationFeed `keyboardDrag`). */
  readonly drag: KeyboardDrag;
  /** For the composer: its editor's `nativeID`... */
  readonly inputNativeID: string;
  /** ...and where it reports its height (ComposerSurface `onHeightChange`). */
  readonly onComposerHeight: (height: number) => void;
}

/**
 * Links a screen's docked composer to its timeline for KeyboardDragArea. The
 * id is the screen's own, so a thread and the child pushed over it never
 * share one. The composer rides the keyboard less its bottom safe area
 * (KeyboardStickyView `opened` offset), so that much of it sits behind the
 * keyboard and the rest stands above it.
 */
export function useKeyboardDrag(): ScreenKeyboardDrag {
  const inputNativeID = `composer.input.${useId()}`;
  const { bottom } = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const drag = useMemo(
    () => ({ inputNativeID, offset: Math.max(0, height - bottom) }),
    [inputNativeID, height, bottom],
  );
  return { drag, inputNativeID, onComposerHeight: setHeight };
}

/** Android 11 (API 30) is the first to let an app move the keyboard (WindowInsetsAnimationController). */
export const ANDROID_KEYBOARD_CONTROL_API = 30;

export interface TimelineKeyboard {
  /** The timeline's own `keyboardDismissMode`. */
  readonly dismissMode: NonNullable<ScrollViewProps["keyboardDismissMode"]>;
  /** Whether a KeyboardGestureArea around the timeline tracks the finger. */
  readonly gestureArea: boolean;
}

/**
 * How a drag down the timeline puts the keyboard away: the
 * keyboard follows the finger frame by frame, as in Messages, and the
 * composer rides it (KeyboardStickyView, on the UI thread).
 *
 * - iOS: the scroll view's interactive mode. KeyboardGestureArea extends the
 *   keyboard's top by the composer's height (an invisible input accessory
 *   view, left out of every height react-native-keyboard-controller
 *   reports), so the keyboard starts moving when the finger reaches the
 *   composer, not the keys below it.
 * - Android 11+: KeyboardGestureArea drives the keyboard. Its `ios`
 *   interpolator moves it only once the finger reaches the composer, and
 *   the list must not dismiss it on its own.
 * - Android before 11: nothing can move the keyboard with the finger, so a
 *   drag puts it away.
 */
export function timelineKeyboard(os: string, version: number | string): TimelineKeyboard {
  if (os === "ios") return { dismissMode: "interactive", gestureArea: true };
  if (os === "android" && Number(version) >= ANDROID_KEYBOARD_CONTROL_API)
    return { dismissMode: "none", gestureArea: true };
  return { dismissMode: "on-drag", gestureArea: false };
}

export const TIMELINE_KEYBOARD = timelineKeyboard(Platform.OS, Platform.Version);

/**
 * Wraps the timeline so a drag down it takes the keyboard with the finger
 * (see `timelineKeyboard`). Without a composer (`drag` undefined) the
 * keyboard's own top is where the finger takes it.
 */
export function KeyboardDragArea({
  drag,
  children,
}: {
  readonly drag: KeyboardDrag | undefined;
  readonly children: ReactNode;
}) {
  if (!TIMELINE_KEYBOARD.gestureArea) return children;
  return (
    <KeyboardGestureArea
      style={styles.fill}
      interpolator="ios"
      offset={drag?.offset ?? 0}
      {...(drag ? { textInputNativeID: drag.inputNativeID } : {})}
      testID="conversation.keyboard-drag"
    >
      {children}
    </KeyboardGestureArea>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
