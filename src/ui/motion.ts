import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";

/**
 * Motion rules (after T3 Code): opacity press feedback, short
 * fades, brief layout transitions, nothing on first mount, and under reduced
 * motion only instant or opacity changes.
 */
export const MOTION = {
  pressOpacity: 0.7,
  /** Fades run 120-200 ms. */
  fade: { in: 160, out: 120 },
  /** Layout transitions run 180-250 ms. */
  layout: 220,
} as const;

/**
 * The OS reduced-motion setting: iOS Reduce Motion, Android "Remove
 * animations" (animator duration scale 0). Follows changes while mounted.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReduced(value);
    });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

/**
 * False for the first render and true after the first frame, so content that
 * appears with the screen does not animate in (T3 `animationsReady`).
 */
export function useAnimationsReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return ready;
}

export interface MotionPolicy {
  /** Reanimated `layout` prop: undefined while not ready or under reduced motion. */
  readonly layout: LinearTransition | undefined;
  /** Reanimated `entering`: fades stay under reduced motion (opacity only). */
  readonly entering: FadeIn | undefined;
  readonly exiting: FadeOut | undefined;
}

/** Pure policy so the rules are testable without a renderer. */
export function motionPolicy(ready: boolean, reducedMotion: boolean): MotionPolicy {
  if (!ready) return { layout: undefined, entering: undefined, exiting: undefined };
  return {
    layout: reducedMotion ? undefined : LinearTransition.duration(MOTION.layout),
    entering: FadeIn.duration(MOTION.fade.in),
    exiting: FadeOut.duration(MOTION.fade.out),
  };
}

/** The animation props for a component that appears, disappears or moves. */
export function useMotion(): MotionPolicy {
  const ready = useAnimationsReady();
  const reduced = useReducedMotion();
  return useMemo(() => motionPolicy(ready, reduced), [ready, reduced]);
}
