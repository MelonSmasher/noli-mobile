import { useMemo, useRef } from "react";
import type { GestureResponderEvent } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

/** A touch that moves at most this far (pt)... */
export const TAP_SLOP = 10;
/** ...and lifts within this long (ms) is a tap, not a scroll or a long press. */
export const TAP_MS = 350;
/**
 * A touch this soon (ms) after the glide ended still counts as stopping it:
 * in a bounce, iOS reports the momentum end before the touch that caused it
 * (React Native ScrollView's `_isAnimating` allows for the same).
 */
export const GLIDE_END_MS = 50;

export interface TouchPoint {
  readonly x: number;
  readonly y: number;
  readonly t: number;
}

/** Whether a touch from `start` to `end` was a tap. */
export function isTap(start: TouchPoint, end: TouchPoint): boolean {
  return (
    Math.abs(end.x - start.x) <= TAP_SLOP &&
    Math.abs(end.y - start.y) <= TAP_SLOP &&
    end.t - start.t <= TAP_MS
  );
}

function point(event: GestureResponderEvent): TouchPoint {
  const { pageX, pageY, timestamp } = event.nativeEvent;
  return { x: pageX, y: pageY, t: timestamp };
}

/** The timeline's raw-touch observers and the list's momentum reports. */
export interface TapDismissesKeyboard {
  readonly onTouchStart: (event: GestureResponderEvent) => void;
  readonly onTouchEnd: (event: GestureResponderEvent) => void;
  readonly momentumBegan: () => void;
  readonly momentumEnded: () => void;
}

/**
 * Touch handlers for the timeline: a tap on it puts the keyboard away, as in
 * Messages. They watch raw touches without becoming the responder, so rows,
 * links and buttons still get the tap; a drag takes the keyboard down with
 * the finger instead (keyboard-drag.tsx). Multi-finger touches never count,
 * and neither does a touch that lands while the list is still gliding: that
 * touch stops the scroll, as on any iOS list, and only that. The list
 * reports its momentum through `momentumBegan` / `momentumEnded`; the empty
 * timeline has none.
 */
export function useTapDismissesKeyboard(): TapDismissesKeyboard {
  const start = useRef<TouchPoint | null>(null);
  const gliding = useRef(false);
  const glideEnded = useRef(Number.NEGATIVE_INFINITY);
  // This touch landed on a gliding list, so it is the one that stops it.
  const stopping = useRef(false);
  return useMemo(
    () => ({
      onTouchStart: (event: GestureResponderEvent) => {
        // Judged when the finger lands: stopping the glide may end the
        // momentum before the finger lifts.
        stopping.current = gliding.current || performance.now() - glideEnded.current < GLIDE_END_MS;
        start.current =
          stopping.current || event.nativeEvent.touches.length > 1 ? null : point(event);
      },
      onTouchEnd: (event: GestureResponderEvent) => {
        const from = start.current;
        start.current = null;
        // A touch always halts a gliding list, but iOS reports no momentum end
        // when a touch halts it; the stopping touch closes the glide instead.
        if (stopping.current) gliding.current = false;
        stopping.current = false;
        if (from && KeyboardController.isVisible() && isTap(from, point(event))) {
          void KeyboardController.dismiss();
        }
      },
      momentumBegan: () => {
        gliding.current = true;
      },
      momentumEnded: () => {
        gliding.current = false;
        glideEnded.current = performance.now();
      },
    }),
    [],
  );
}
