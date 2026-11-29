import { useMemo, useRef, type ReactNode } from "react";
import { StyleSheet } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { AppText, type TextTone } from "./AppText";
import { playHaptic } from "./haptics";
import { SPACE } from "./metrics";
import { useTheme, type MobileColors } from "./theme";
import { Touchable } from "./Touchable";

export interface SwipeAction {
  readonly id: string;
  readonly label: string;
  readonly tone: "accent" | "warn" | "bad" | "neutral";
  readonly onPress: () => void;
}

export interface SwipeableRowProps {
  /** Trailing actions; the first is the full-swipe action. */
  readonly actions: readonly SwipeAction[];
  readonly children: ReactNode;
  readonly testID?: string;
}

const ACTION_WIDTH = 76;
/** Dragging past this many points arms the full swipe (T3 `thread-swipe-actions`). */
export const FULL_SWIPE_DISTANCE = 220;

/**
 * The drag that arms a full swipe for a tray of `actionCount` actions: at
 * least FULL_SWIPE_DISTANCE and 44 pt past the open tray (T3
 * `thread-swipe-actions`), so an opened tray never sits inside the armed zone.
 */
export function fullSwipeThreshold(actionCount: number): number {
  return Math.max(FULL_SWIPE_DISTANCE, actionCount * ACTION_WIDTH + 44);
}

/** Points of travel over which the tray fades in. Declared before the worklet that captures it. */
const TRAY_REVEAL = 8;

/**
 * The tray's opacity for the row's translation: hidden while the row rests,
 * fully shown once it has moved `TRAY_REVEAL` points. The tray sits under the
 * row, and the row's press feedback is translucent, so a tray drawn at rest
 * shows through a tapped row instead of the row itself highlighting (T3 fades
 * its tray in the same way, `thread-swipe-actions` actionOpacity).
 */
export function trayOpacity(translation: number): number {
  "worklet";
  return Math.min(1, Math.max(0, -translation / TRAY_REVEAL));
}

/**
 * Whether a release commits the full-swipe action. Arming follows the drag
 * only; the intent is latched when the finger lifts, before the row springs
 * to the open tray or back, so the settling animation can neither disarm a
 * real full swipe nor arm a partial one.
 */
export class FullSwipeLatch {
  private dragging = false;
  private armed = false;
  private latched = false;

  constructor(
    private readonly threshold: number,
    private readonly onArm: () => void,
  ) {}

  /** The user starts dragging the row (open or closed). */
  dragStart(): void {
    this.dragging = true;
    this.armed = false;
    this.latched = false;
  }

  /** The row's translation changed (drag frames and settling frames alike). */
  move(translation: number): void {
    if (!this.dragging) return;
    const armed = -translation >= this.threshold;
    if (armed && !this.armed) this.onArm();
    this.armed = armed;
  }

  /** The finger lifted and the row starts springing to `opening` or closed. */
  release(opening: boolean): void {
    this.dragging = false;
    this.latched = opening && this.armed;
    this.armed = false;
  }

  /** The row finished opening: true when that release was a full swipe. */
  opened(): boolean {
    const commit = this.latched;
    this.latched = false;
    return commit;
  }
}

/** Soft fills over the section with their contrast-safe text (see theme/roles). */
const FILL: Record<SwipeAction["tone"], keyof MobileColors> = {
  accent: "accentSoft",
  warn: "warnSoft",
  bad: "badSoft",
  neutral: "card",
};
const TEXT: Record<SwipeAction["tone"], TextTone> = {
  accent: "accent",
  warn: "warn",
  bad: "bad",
  neutral: "text",
};

/**
 * A row with trailing swipe actions. Releasing past fullSwipeThreshold runs
 * the first action; crossing it while dragging plays the medium "armed" impact.
 */
export function SwipeableRow({ actions, children, testID }: SwipeableRowProps) {
  const swipeable = useRef<SwipeableMethods>(null);
  const primary = actions[0];
  const latch = useMemo(
    () => new FullSwipeLatch(fullSwipeThreshold(actions.length), () => playHaptic("swipeArmed")),
    [actions.length],
  );

  const run = (action: SwipeAction) => {
    playHaptic("listAction");
    swipeable.current?.close();
    action.onPress();
  };

  return (
    <ReanimatedSwipeable
      ref={swipeable}
      friction={1.6}
      rightThreshold={ACTION_WIDTH / 2}
      overshootRight={primary !== undefined}
      renderRightActions={(_progress, translation) => (
        <TrailingActions
          actions={actions}
          translation={translation}
          onTranslation={(value) => latch.move(value)}
          onRun={run}
        />
      )}
      onSwipeableOpenStartDrag={() => latch.dragStart()}
      onSwipeableCloseStartDrag={() => latch.dragStart()}
      // Gesture Handler schedules these at release, before the spring runs.
      onSwipeableWillOpen={() => latch.release(true)}
      onSwipeableWillClose={() => latch.release(false)}
      onSwipeableOpen={() => {
        if (latch.opened() && primary) run(primary);
      }}
      testID={testID}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

function TrailingActions({
  actions,
  translation,
  onTranslation,
  onRun,
}: {
  readonly actions: readonly SwipeAction[];
  readonly translation: SharedValue<number>;
  readonly onTranslation: (translation: number) => void;
  readonly onRun: (action: SwipeAction) => void;
}) {
  const { colors } = useTheme();
  useAnimatedReaction(
    () => translation.value,
    (value, previous) => {
      if (value !== previous) scheduleOnRN(onTranslation, value);
    },
  );
  const reveal = useAnimatedStyle(() => ({ opacity: trayOpacity(translation.value) }));
  return (
    <Animated.View style={[styles.actions, reveal]}>
      {actions.map((action) => (
        <Touchable
          key={action.id}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={() => onRun(action)}
          style={[styles.action, { backgroundColor: colors[FILL[action.tone]] }]}
        >
          <AppText variant="label" weight="semibold" tone={TEXT[action.tone]} numberOfLines={1}>
            {action.label}
          </AppText>
        </Touchable>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row" },
  action: {
    width: ACTION_WIDTH,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: SPACE.xs,
  },
});
