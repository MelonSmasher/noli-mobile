import { NavigationContext } from "@react-navigation/native";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import { type SharedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { clockFrame } from "../motion";
import { ClockController, type FrameDriver } from "./controller";

/**
 * The one animation clock every brand motif reads. A single
 * Reanimated frame callback advances `time` while the controller lets it run
 * and publishes the step frames and the 24 fps phase-locked time from it;
 * motifs bind animated props to these shared values instead of keeping their
 * own timers.
 */
export interface ClockValues {
  /** Milliseconds of running time; stands still while the clock is paused. */
  readonly time: SharedValue<number>;
  /** Spinner frame (80 ms), OmpProgress frame (100 ms), TaskGlyph frame (120 ms). */
  readonly spinner: SharedValue<number>;
  readonly omp: SharedValue<number>;
  readonly task: SharedValue<number>;
  /** Streaming cursor: 1 in the visible half of its 1 s blink. */
  readonly cursor: SharedValue<number>;
  /** Phase-locked time for glows and the sweep (24 fps, held after `MOTION_MS`). */
  readonly locked: SharedValue<number>;
  /** Frame callbacks run so far (diagnostics and tests). */
  readonly frames: SharedValue<number>;
}

/** A frame source other than Reanimated's (tests): calls `tick(dtMs)` per frame while running. */
export interface ManualFrameSource extends FrameDriver {
  attach(tick: (dtMs: number) => void): () => void;
}

interface ClockContextValue {
  readonly controller: ClockController;
  readonly values: ClockValues;
  readonly reducedMotion: boolean;
}

const ClockContext = createContext<ClockContextValue | null>(null);
const VisibilityContext = createContext(true);

/** Longest step one frame may advance the clock, so a stall does not skip motion. */
const MAX_FRAME_STEP_MS = 100;

export function BrandClockProvider({
  reducedMotion,
  frameSource,
  children,
}: {
  /** The OS (or in-app) reduced-motion setting: motifs render their static frames. */
  readonly reducedMotion: boolean;
  readonly frameSource?: ManualFrameSource;
  readonly children: ReactNode;
}) {
  const values: ClockValues = {
    time: useSharedValue(0),
    spinner: useSharedValue(0),
    omp: useSharedValue(0),
    task: useSharedValue(0),
    cursor: useSharedValue(1),
    locked: useSharedValue(0),
    frames: useSharedValue(0),
  };
  const { time, spinner, omp, task, cursor, locked, frames } = values;

  const tick = (dtMs: number) => {
    "worklet";
    const now = time.get() + Math.min(Math.max(dtMs, 0), MAX_FRAME_STEP_MS);
    time.set(now);
    frames.set(frames.get() + 1);
    const frame = clockFrame(now);
    // Assign only on change: each assignment re-runs the motifs bound to it.
    if (spinner.get() !== frame.spinner) spinner.set(frame.spinner);
    if (omp.get() !== frame.omp) omp.set(frame.omp);
    if (task.get() !== frame.task) task.set(frame.task);
    const visible = frame.cursorVisible ? 1 : 0;
    if (cursor.get() !== visible) cursor.set(visible);
    if (locked.get() !== frame.locked) locked.set(frame.locked);
  };

  const callback = useFrameCallback((info) => {
    "worklet";
    tick(info.timeSincePreviousFrame ?? 0);
  }, false);

  const [controller] = useState(
    () =>
      new ClockController(frameSource ?? { setRunning: (running) => callback.setActive(running) }),
  );

  useEffect(() => frameSource?.attach(tick), [frameSource]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    controller.setReducedMotion(reducedMotion);
  }, [controller, reducedMotion]);

  const appActive = useAppActive();
  useEffect(() => {
    controller.setAppActive(appActive);
  }, [controller, appActive]);

  const context = useMemo(
    () => ({ controller, values, reducedMotion }),
    // Shared values are stable for the provider's lifetime.
    [controller, reducedMotion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return <ClockContext.Provider value={context}>{children}</ClockContext.Provider>;
}

/**
 * Marks a subtree as on- or off-screen, e.g. a list row from LegendList
 * viewability. Nested scopes combine: a motif animates only if every scope
 * above it is visible.
 */
export function MotionVisibility({
  visible,
  children,
}: {
  readonly visible: boolean;
  readonly children: ReactNode;
}) {
  const parent = useContext(VisibilityContext);
  return (
    <VisibilityContext.Provider value={parent && visible}>{children}</VisibilityContext.Provider>
  );
}

/**
 * Whether the app is in the foreground. "unknown" (before the first native
 * event) counts as foreground; only background and iOS's inactive (app
 * switcher, Control Centre) pause.
 */
export function useAppActive(): boolean {
  const [state, setState] = useState(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setState);
    return () => subscription.remove();
  }, []);
  return state !== "background" && state !== "inactive";
}

function useClockContext(): ClockContextValue {
  const context = useContext(ClockContext);
  if (!context) throw new Error("Brand motifs need a BrandClockProvider above them.");
  return context;
}

/** Whether the screen containing the caller is focused; true outside a navigator. */
export function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!navigation) return () => undefined;
      const offFocus = navigation.addListener("focus", changed);
      const offBlur = navigation.addListener("blur", changed);
      return () => {
        offFocus();
        offBlur();
      };
    },
    [navigation],
  );
  return useSyncExternalStore(subscribe, () => navigation?.isFocused() ?? true);
}

export interface Motif {
  /** Draw the animated version; otherwise draw the static (reduced-motion / paused) frame. */
  readonly animate: boolean;
  readonly reducedMotion: boolean;
  readonly clock: ClockValues;
}

/**
 * For a motif that animates while `active` (e.g. a spinner while running).
 * The motif holds the clock only while it is active, its screen is focused
 * and its row is visible; otherwise it detaches from the clock entirely.
 */
export function useMotif(active = true): Motif {
  const { controller, values, reducedMotion } = useClockContext();
  const focused = useScreenFocused();
  const visible = useContext(VisibilityContext);
  const animate = active && focused && visible && !reducedMotion;
  useEffect(() => (animate ? controller.acquire() : undefined), [animate, controller]);
  return { animate, reducedMotion, clock: values };
}

/**
 * Whether a motion that runs off the brand clock (a native-driver loop, T3's
 * live shimmer) may play: reduced motion is off, the app is in front, its
 * screen is focused and its row is on screen. It never holds the clock.
 */
export function useMotionAllowed(): boolean {
  const { reducedMotion } = useClockContext();
  const focused = useScreenFocused();
  const visible = useContext(VisibilityContext);
  const active = useAppActive();
  return active && focused && visible && !reducedMotion;
}

export interface ClockStatus {
  /** Whether the clock's frame callback is running. */
  readonly running: boolean;
  /** Frame callbacks run so far. */
  readonly frames: SharedValue<number>;
}

export function useClockStatus(): ClockStatus {
  const { controller, values } = useClockContext();
  const running = useSyncExternalStore(controller.subscribe, () => controller.isRunning);
  return { running, frames: values.frames };
}
