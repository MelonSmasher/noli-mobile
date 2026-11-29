import type { ThreadActivity } from "@melonsmasher/noli-contracts";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import { OmpProgress } from "./Braille";
import { useTheme } from "../ui/theme";
import { useMotif } from "./clock/BrandClock";
import { colorMix } from "./paint";
import { Glow } from "./Glow";
import { GHOST_BOB, pingPong } from "./motion";
import { NoliIcon } from "./NoliIcon";
import { MONO_FONT_FAMILY } from "../fonts";

export interface ThreadStatusProps {
  readonly activity: ThreadActivity;
  readonly unread: boolean;
  readonly attention: boolean;
  readonly settled: boolean;
  /** Name of the thread's machine while it is offline; the row keeps its last known state. */
  readonly offline?: string | null;
  readonly activeAgentCount?: number;
  readonly testID?: string;
}

/** What the status glyph shows; the decision table of desktop `ThreadStatus`. */
export type ThreadStatusLook =
  | { kind: "offline"; label: string }
  | { kind: "agents"; label: string; count: number }
  | { kind: "waiting"; label: string }
  | { kind: "settling"; label: string; attention: boolean }
  | {
      kind: "progress";
      label: string;
      working: boolean;
      tone: "accent" | "warn" | "faint" | "bad" | "ok";
      glow: boolean;
    };

export function threadStatusLook({
  activity,
  unread,
  attention,
  settled,
  offline = null,
  activeAgentCount = 0,
}: Omit<ThreadStatusProps, "testID">): ThreadStatusLook {
  if (offline) return { kind: "offline", label: `${offline} is offline` };
  if (activeAgentCount > 0) {
    return { kind: "agents", label: `${activeAgentCount} active agents`, count: activeAgentCount };
  }
  if (activity === "waiting") return { kind: "waiting", label: "Waiting on task" };
  if (activity === "settling") {
    return {
      kind: "settling",
      attention,
      label: attention
        ? "Needs attention; background work still pending"
        : "Finishing: turn done, background work pending",
    };
  }
  const working = activity === "running" || activity === "starting";
  if (working) {
    return {
      kind: "progress",
      working,
      tone: "accent",
      glow: false,
      label: activity === "starting" ? "Starting" : "Running",
    };
  }
  let tone: "warn" | "faint" | "bad" | "ok";
  let label: string;
  if (activity === "needs_input") [tone, label] = ["warn", "Waiting for input"];
  else if (!unread) [tone, label] = ["faint", "Read"];
  else if (activity === "failed" || attention) [tone, label] = ["bad", "Problem"];
  else if (settled) [tone, label] = ["faint", "Settled"];
  else [tone, label] = ["ok", "Done"];
  return { kind: "progress", working, tone, glow: unread && !settled, label };
}

function Bob({
  time,
  children,
}: {
  readonly time: SharedValue<number>;
  readonly children: ReactNode;
}) {
  const style = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: pingPong(
          time.value,
          GHOST_BOB.durationMs,
          GHOST_BOB.amplitude,
          -GHOST_BOB.amplitude,
        ),
      },
    ],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/**
 * The thread row's status glyph (desktop `ThreadStatus`): OmpProgress while
 * running (π when idle), settling ⋯, offline cloud, waiting clock, the
 * active-agents ghost with its count badge bobbing ±2 px over 4 s, and the
 * status glow on unread outcomes.
 */
export function ThreadStatusGlyph(props: ThreadStatusProps) {
  const { colors } = useTheme();
  const look = threadStatusLook(props);
  const { animate, clock } = useMotif(look.kind === "agents");
  let glyph: ReactNode;
  switch (look.kind) {
    case "offline":
      glyph = <NoliIcon name="cloud-off" size={15} color={colors.warn} />;
      break;
    case "agents": {
      const ghost = <NoliIcon name="ghost" size={18} color={colors.accent} />;
      glyph = (
        <View style={styles.agents}>
          {animate ? <Bob time={clock.time}>{ghost}</Bob> : ghost}
          <View style={[styles.count, { backgroundColor: colors.accentSoft }]}>
            {/* Decorative: the wrapper's label carries the count. */}
            <Text
              accessible={false}
              aria-hidden
              style={[styles.countText, { color: colors.accent }]}
            >
              {look.count}
            </Text>
          </View>
        </View>
      );
      break;
    }
    case "waiting":
      glyph = <NoliIcon name="clock" size={18} color={colors.muted} />;
      break;
    case "settling":
      glyph = (
        <Text
          accessible={false}
          aria-hidden
          style={[
            styles.settling,
            { color: look.attention ? colors.bad : colorMix(colors.accent, 0.55, colors.faint) },
          ]}
        >
          ⋯
        </Text>
      );
      break;
    case "progress": {
      const color = colors[look.tone];
      glyph = (
        <Glow color={color} active={look.glow} radius={12}>
          <OmpProgress active={look.working} color={color} />
        </Glow>
      );
      break;
    }
  }
  return (
    <View
      style={[styles.status, look.kind === "agents" && styles.wide]}
      // One labelled image: React Native views default to not accessible, and
      // the count/ellipsis text inside must not be read on its own.
      accessible
      accessibilityRole="image"
      accessibilityLabel={look.label}
      testID={props.testID}
    >
      {glyph}
    </View>
  );
}

const styles = StyleSheet.create({
  status: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  wide: { width: "auto", minWidth: 24 },
  agents: { flexDirection: "row", alignItems: "center", gap: 2 },
  count: {
    minWidth: 15,
    height: 15,
    paddingHorizontal: 3,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: { fontFamily: MONO_FONT_FAMILY, fontSize: 10, fontVariant: ["tabular-nums"] },
  settling: { fontFamily: MONO_FONT_FAMILY, fontSize: 18, lineHeight: 20 },
});
