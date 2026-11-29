import type { UsagePoint } from "@melonsmasher/noli-contracts";
import { memo, useMemo, useState } from "react";
import {
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
} from "react-native";
import { Circle, G, Line, Path, Svg } from "react-native-svg";

import { AppText } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { requireColor, toRgba } from "../../ui/theme/color";
import {
  chartRuns,
  chartSlots,
  describeSlot,
  peakText,
  plotLabels,
  plotPeaks,
  slotX,
  type ChartBox,
  type ChartMode,
  type PlotKey,
} from "./chart";
import { bucketLabel } from "./format";

const PLOT_HEIGHT = 92;
const PAD = 4;
const DASH = "4 3";

export interface UsageChartProps {
  readonly points: readonly UsagePoint[];
  readonly bucketMs: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly mode: ChartMode;
  /** Laid-out width before the first layout pass (and under Jest). */
  readonly initialWidth: number;
  readonly testID?: string;
}

/**
 * Usage and Costs trends: smooth monotone filled lines, one plot per measure
 * (desktop `UsageChart.svelte`). Unrecorded buckets continue at zero, an
 * unavailable recorded bucket breaks the line, estimated or partial values
 * draw dashed with hollow markers. Each bucket is readable by touch (scrub)
 * and by VoiceOver/TalkBack (adjustable: swipe up/down moves bucket by bucket).
 *
 * Chart engine: one shared react-native-svg chart on both platforms (the
 * issue's default) so dashed and broken segments mean the same on iOS and
 * Android; geometry is computed once per answer and the scrub only moves a
 * cursor line.
 */
export const UsageChart = memo(function UsageChart({
  points,
  bucketMs,
  fromMs,
  toMs,
  mode,
  initialWidth,
  testID,
}: UsageChartProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [width, setWidth] = useState(initialWidth);
  const [active, setActive] = useState<number | null>(null);
  const slots = useMemo(
    () => chartSlots(points, bucketMs, fromMs, toMs, mode),
    [points, bucketMs, fromMs, toMs, mode],
  );
  const peaks = useMemo(() => plotPeaks(slots, mode), [slots, mode]);
  const box: ChartBox = useMemo(
    () => ({ width: Math.max(1, width), height: PLOT_HEIGHT, pad: PAD }),
    [width],
  );
  const labels = plotLabels(mode);
  const label = (ms: number) => bucketLabel(ms, bucketMs);
  const plots = useMemo(
    () =>
      (["primary", "secondary"] as const).map((key) => ({
        key,
        known: slots.some((slot) => slot[key].value !== null),
        runs: chartRuns(slots, key, peaks[key], box),
      })),
    [slots, peaks, box],
  );
  const series: Record<PlotKey, string> = { primary: colors.accent, secondary: colors.info };
  const fill = (key: PlotKey) => toRgba(requireColor(series[key], "series"), 0.22);
  const index = active === null ? null : Math.min(active, slots.length - 1);
  const current = index === null ? null : (slots[index] ?? null);
  const readout = current
    ? describeSlot(current, mode, label)
    : slots.length
      ? `${label(Math.max(fromMs, slots[0]!.at))} to ${label(toMs)}. Touch the chart to read each point.`
      : "Nothing recorded yet.";

  const scrub = (event: GestureResponderEvent) => {
    if (!slots.length) return;
    const x = event.nativeEvent.locationX;
    setActive(Math.max(0, Math.min(slots.length - 1, Math.floor((x / box.width) * slots.length))));
  };
  const adjust = (event: AccessibilityActionEvent) => {
    if (!slots.length) return;
    const last = slots.length - 1;
    const from = index ?? -1;
    const next = event.nativeEvent.actionName === "increment" ? from + 1 : from - 1;
    setActive(Math.max(0, Math.min(last, next < 0 ? 0 : next)));
  };

  return (
    <View testID={testID} style={styles.chart}>
      {plots.map((plot) => (
        <View key={plot.key} style={styles.plot}>
          <View style={styles.heading}>
            <View style={styles.legend}>
              <View style={[styles.swatch, { backgroundColor: series[plot.key] }]} />
              <AppText variant="caption" tone="text2">
                {labels[plot.key]}
              </AppText>
            </View>
            <AppText variant="caption" tone="muted">
              {plot.known ? `Peak ${peakText(mode, plot.key, peaks[plot.key])}` : "Amounts unknown"}
            </AppText>
          </View>
          <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={`${labels[plot.key]} over time`}
            accessibilityValue={{
              text: current
                ? readout
                : slots[0]
                  ? describeSlot(slots[0], mode, label)
                  : "Nothing recorded",
            }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={adjust}
            onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
            onStartShouldSetResponder={() => true}
            onResponderGrant={scrub}
            onResponderMove={scrub}
            onResponderTerminationRequest={() => true}
            testID={testID ? `${testID}.${plot.key}` : undefined}
          >
            <Svg width={box.width} height={PLOT_HEIGHT}>
              <Line
                x1={PAD}
                x2={box.width - PAD}
                y1={PLOT_HEIGHT - PAD}
                y2={PLOT_HEIGHT - PAD}
                stroke={colors.borderStrong}
                strokeWidth={1}
              />
              {plot.runs.map((run, runIndex) => (
                <G key={runIndex}>
                  {run.area ? <Path d={run.area} fill={fill(plot.key)} /> : null}
                  {run.line ? (
                    <Path
                      d={run.line}
                      fill="none"
                      stroke={series[plot.key]}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : null}
                  {run.estimated ? (
                    <Path
                      d={run.estimated}
                      fill="none"
                      stroke={series[plot.key]}
                      strokeWidth={2}
                      strokeDasharray={DASH}
                      strokeLinecap="round"
                    />
                  ) : null}
                  {run.markers.map((marker, markerIndex) => (
                    <Circle
                      key={markerIndex}
                      cx={marker.x}
                      cy={marker.y}
                      r={2.5}
                      fill={marker.approximate ? colors.screen : series[plot.key]}
                      stroke={series[plot.key]}
                      strokeWidth={1.5}
                    />
                  ))}
                </G>
              ))}
              {index !== null ? (
                <Line
                  x1={slotX(index, slots.length, box)}
                  x2={slotX(index, slots.length, box)}
                  y1={0}
                  y2={PLOT_HEIGHT}
                  stroke={colors.borderStrong}
                  strokeWidth={1}
                />
              ) : null}
            </Svg>
          </View>
        </View>
      ))}
      <AppText
        variant="caption"
        tone="text2"
        accessibilityLiveRegion="polite"
        testID={testID ? `${testID}.readout` : undefined}
      >
        {readout}
      </AppText>
    </View>
  );
});

const useStyles = makeStyles(() =>
  StyleSheet.create({
    chart: { gap: SPACE.xs },
    plot: { gap: SPACE.xxs },
    heading: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
    legend: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs + 2 },
    swatch: { width: 8, height: 8, borderRadius: 2 },
  }),
);
