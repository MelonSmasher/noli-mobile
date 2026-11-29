import { formatDuration, type ActivityEntry } from "@melonsmasher/noli-presentation/timeline";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import { EffortBrain, OmpProgress } from "../../../brand";
import { useMotionAllowed } from "../../../brand/clock/BrandClock";
import { AppText } from "../../../ui/AppText";
import { useTheme } from "../../../ui/theme";
import { nextSecondChange } from "../../composer/dock/elapsed-clock";
import { ElapsedText } from "../../composer/dock/ElapsedText";
import { useConversationEnvironment } from "../conversation-context";
import { WORKING_HEIGHT } from "../feed/projector";
import { ActivityIcon, ROW_COLUMN_GAP, RowHead } from "../parts";

/** T3 mobile's live shimmer (`thread-work-log.tsx` `ShimmeringWorkContent`): a 72 px highlight… */
export const SHIMMER_WIDTH = 72;
/** …sweeping the label in 1,350 ms, then resting for 1,450 ms. */
export const SHIMMER_SWEEP_MS = 1350;
export const SHIMMER_PAUSE_MS = 1450;
/**
 * The highlight's soft edges. T3 masks the highlighted copy with a gradient
 * (transparent, .12, .55, 1, .55, .12, transparent); without a mask view the
 * window is cut into strips, each showing the copy at that strip's strength.
 */
const STRIP = 8;
const STRIPS = [0.04, 0.13, 0.35, 0.68, 1, 0.68, 0.35, 0.13, 0.04];

/**
 * A live label (T3 `ShimmeringWorkContent`): the muted label, with a 72 px
 * highlight crossing it on React Native's native driver, never the JS thread
 * or the brand clock. It plays only while motion is allowed: reduced motion
 * off, the app in front, its screen focused and its row on screen.
 */
export function ShimmerText({
  children,
  testID,
}: {
  readonly children: string;
  readonly testID?: string;
}) {
  const allowed = useMotionAllowed();
  const [width, setWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);
  const sweep = Math.min(width, Math.ceil(textWidth));
  const [progress] = useState(() => new Animated.Value(0));
  const on = allowed && sweep > 0;
  useEffect(() => {
    progress.setValue(0);
    if (!on) return;
    // One timing covers the sweep and the pause, so the native driver loops it alone.
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: SHIMMER_SWEEP_MS + SHIMMER_PAUSE_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [on, sweep, progress]);
  const motion = useMemo(() => {
    const inputRange = [0, SHIMMER_SWEEP_MS / (SHIMMER_SWEEP_MS + SHIMMER_PAUSE_MS), 1];
    return {
      window: progress.interpolate({ inputRange, outputRange: [-SHIMMER_WIDTH, sweep, sweep] }),
      // The copy moves back as far as the window moves on, so it sits on the label.
      copy: progress.interpolate({ inputRange, outputRange: [SHIMMER_WIDTH, -sweep, -sweep] }),
    };
  }, [progress, sweep]);
  return (
    <View
      style={styles.shimmer}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      testID={testID}
    >
      <AppText
        variant="footnote"
        tone="muted"
        numberOfLines={1}
        onTextLayout={(event) => setTextWidth(event.nativeEvent.lines[0]?.width ?? 0)}
      >
        {children}
      </AppText>
      {on ? (
        <Animated.View
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.window, { transform: [{ translateX: motion.window }] }]}
        >
          {STRIPS.map((opacity, index) => (
            <View key={index} style={[styles.strip, { left: index * STRIP, opacity }]}>
              <Animated.View
                style={[
                  styles.copy,
                  { left: -index * STRIP, width, transform: [{ translateX: motion.copy }] },
                ]}
              >
                <AppText variant="footnote" tone="text" numberOfLines={1}>
                  {children}
                </AppText>
              </Animated.View>
            </View>
          ))}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The effort brain of a thought: the live session's while it thinks, else the one it recorded. */
export function ThoughtBrain({ entry }: { readonly entry?: ActivityEntry | null }) {
  const { live } = useConversationEnvironment();
  const thinking = live?.process === "live" ? live.session?.thinking : null;
  const level =
    (entry?.kind === "detail" ? ((entry.active ? thinking : null) ?? entry.effort) : thinking) ??
    "unavailable";
  return (
    <ActivityIcon>
      <EffortBrain level={level} compact />
    </ActivityIcon>
  );
}

/**
 * T3's live thought line (`liveThoughtLine`) above the live or Thinking row:
 * the latest thought's heading or first sentence, at most four lines.
 */
export function ThoughtLine({
  text,
  entry,
}: {
  readonly text: string;
  readonly entry?: ActivityEntry | null;
}) {
  return (
    <View style={styles.thought} testID="live.thought">
      <ThoughtBrain {...(entry ? { entry } : {})} />
      <AppText variant="footnote" tone="muted" numberOfLines={4} style={styles.thoughtText}>
        {text}
      </AppText>
    </View>
  );
}

/** T3's working timer (`formatWorkingTimerNow`): seconds under a minute, then T3's durations. */
export function workingFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1000);
}

/**
 * T3's working row (`TimelineWorkGroupRows.tsx` `WorkingTimelineRow`) after
 * the active prompt: Noli's braille progress, then `Working for 1m 3s`,
 * woken each second by the shared elapsed clock (one timer for every elapsed
 * text), over a bottom rule. While compacting it reads `Compacting…`.
 */
export const WorkingHeader = memo(function WorkingHeader({
  startedMs,
  compacting,
}: {
  readonly startedMs: number | null;
  readonly compacting: boolean;
}) {
  const { colors } = useTheme();
  let text: ReactNode;
  if (compacting) text = <ShimmerText>Compacting…</ShimmerText>;
  else if (startedMs === null)
    text = (
      <AppText variant="footnote" tone="muted">
        Working…
      </AppText>
    );
  else
    text = (
      <ElapsedText
        variant="footnote"
        tone="muted"
        numberOfLines={1}
        elapsed={() => Date.now() - startedMs}
        nextChange={nextSecondChange}
      >
        {(elapsed) => `Working for ${workingFor(elapsed ?? 0)}`}
      </ElapsedText>
    );
  return (
    <View
      style={[styles.working, { borderBottomColor: colors.separator }]}
      accessibilityRole="header"
      testID="live.working"
    >
      <OmpProgress active />
      <View style={styles.flex}>{text}</View>
    </View>
  );
});

/**
 * T3's Thinking row (`ThreadThinkingRow`): the effort brain and a shimmering
 * `Thinking`, under the latest thought's line, when nothing else is live.
 */
export const ThinkingRow = memo(function ThinkingRow({
  thought,
}: {
  readonly thought: string | null;
}) {
  return (
    <View testID="live.thinking">
      {thought ? <ThoughtLine text={thought} /> : null}
      <RowHead icon={<ThoughtBrain />} status={null} accessibilityLabel="Thinking">
        <ShimmerText>Thinking</ShimmerText>
      </RowHead>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shimmer: { flex: 1, minWidth: 0, overflow: "hidden" },
  window: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: SHIMMER_WIDTH,
    overflow: "hidden",
  },
  strip: { position: "absolute", top: 0, bottom: 0, width: STRIP, overflow: "hidden" },
  copy: { position: "absolute", top: 0 },
  thought: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: ROW_COLUMN_GAP,
    paddingHorizontal: 2,
    paddingVertical: 4,
  },
  thoughtText: { flex: 1, minWidth: 0 },
  working: {
    height: WORKING_HEIGHT - 6,
    marginBottom: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: ROW_COLUMN_GAP,
    paddingHorizontal: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
