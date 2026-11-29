import type { ModelComparisonPair, ServerInfo } from "@melonsmasher/noli-contracts";
import {
  ComparisonLoader,
  comparisonChart,
  comparisonCost,
  comparisonEffort,
  comparisonModelColors,
  comparisonOverview,
  comparisonPairKey,
  comparisonScore,
  comparisonSelection,
  describeComparisonPair,
  visibleComparison,
  type ComparisonViewState,
  type CostScale,
} from "@melonsmasher/noli-presentation/metrics";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Circle, Line, Polyline, Svg, Text as SvgText } from "react-native-svg";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { EmptyState } from "../../ui/EmptyState";
import { SPACE } from "../../ui/metrics";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { seriesColors } from "./fleet";
import { uiErrorCode } from "./gateway-read";
import type { GatewayReader } from "./usage-page";

/** Desktop `policy-form.ts` EFFORT_LABEL. */
export const EFFORT_LABEL: Readonly<Record<string, string>> = {
  auto: "Auto",
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const SCALES = [
  { value: "linear", label: "Linear" },
  { value: "log", label: "Log" },
] as const satisfies readonly { value: CostScale; label: string }[];

export interface ModelComparisonProps {
  readonly machineId: string;
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly read: GatewayReader;
  /** Inputs the comparison depends on: policy revision, accounts, catalogs. */
  readonly revision: string;
  readonly width: number;
}

/**
 * One machine's measured model and effort options by cost and intelligence
 * (desktop `ModelComparison.svelte`, `models.comparison`). The derivations
 * are the shared presentation module's; only a connected machine's own
 * answer is shown, never an old one as current.
 */
export function ModelComparison({
  machineId,
  machineLabel,
  connected,
  read,
  revision,
  width,
}: ModelComparisonProps) {
  const [published, setPublished] = useState<{
    owner: ComparisonLoader;
    state: ComparisonViewState;
  } | null>(null);
  const loader = useMemo(() => {
    const next: ComparisonLoader = new ComparisonLoader({
      target: () => ({ machineId, connected }),
      request: (id) => read(id, { op: "models.comparison" }),
      unavailable: (failure) => uiErrorCode(failure) === "gateway.unavailable",
      publish: (state) => setPublished({ owner: next, state }),
    });
    return next;
    // `revision` is an input the answer depends on: a change starts a new loader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machineId, connected, read, revision]);
  useEffect(() => {
    loader.invalidate();
    return () => loader.release();
  }, [loader]);
  const view = published?.owner === loader ? published.state : loader.state;
  return (
    <ComparisonBody
      view={view}
      target={{ machineId, connected }}
      machineLabel={machineLabel}
      width={width}
      onRefresh={() => void loader.load()}
      onSelect={(pair) => loader.select(pair)}
    />
  );
}

export interface ComparisonBodyProps {
  readonly view: ComparisonViewState;
  readonly target: { machineId: string; connected: boolean };
  readonly machineLabel: string;
  readonly width: number;
  readonly onRefresh: () => void;
  readonly onSelect: (pair: ModelComparisonPair) => void;
}

/** The comparison as published by its loader (render tests drive this directly). */
export function ComparisonBody({
  view,
  target,
  machineLabel,
  width,
  onRefresh,
  onSelect,
}: ComparisonBodyProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [scale, setScale] = useState<CostScale>("linear");
  const result = visibleComparison(view, target);
  const pairs = useMemo(() => result?.pairs ?? [], [result]);
  const overview = comparisonOverview(pairs);
  const selection = comparisonSelection(pairs, view.selectedKey, null);
  // The shared module orders models stably; the theme supplies their colours.
  const modelColors = useMemo(
    () => seriesColors([...comparisonModelColors(pairs).keys()], colors),
    [pairs, colors],
  );
  const chart = useMemo(
    () => comparisonChart(pairs, Math.max(280, width), scale),
    [pairs, width, scale],
  );
  const effort = (value: string) => comparisonEffort(value, EFFORT_LABEL);

  if (!target.connected) {
    return (
      <EmptyState
        variant="card"
        title="Machine offline"
        detail={`Reconnect ${machineLabel} to compare its models. Noli won't show an old comparison as current.`}
        testID="metrics.models.offline"
      />
    );
  }
  if (view.unavailable) {
    return (
      <EmptyState
        variant="card"
        title="Model comparison isn't available yet"
        detail={`Update Noli on ${machineLabel} to compare its models.`}
        testID="metrics.models.unavailable"
      />
    );
  }
  return (
    <View style={styles.body} testID="metrics.models">
      <View style={styles.head}>
        <AppText variant="title" weight="bold" style={styles.grow}>
          {result && pairs.length
            ? `${overview.frontier.length} best-value option${overview.frontier.length === 1 ? "" : "s"} out of ${pairs.length}`
            : "Cost against intelligence"}
        </AppText>
        <Button
          label={view.loading ? "Refreshing…" : "Refresh"}
          tone="neutral"
          busy={view.loading}
          disabled={view.loading}
          onPress={onRefresh}
          accessibilityLabel="Refresh model comparison"
          testID="metrics.models.refresh"
        />
      </View>
      {view.error ? (
        <AppText variant="footnote" tone="bad" accessibilityRole="alert">
          {view.error}
        </AppText>
      ) : null}
      {view.loading && !result ? (
        <AppText variant="footnote" tone="muted">{`Reading models on ${machineLabel}…`}</AppText>
      ) : null}
      {result ? (
        <>
          {view.loading ? (
            <AppText variant="caption" tone="muted">
              Refreshing. Showing the previous result until the new one arrives.
            </AppText>
          ) : null}
          {result.data.stale ? (
            <AppText
              variant="caption"
              tone="warn"
            >{`These benchmarks are out of date. Refresh to read the latest comparison from ${machineLabel}.`}</AppText>
          ) : null}
          {!result.judge_model ? (
            <AppText
              variant="caption"
              tone="warn"
            >{`No Judge model is available on ${machineLabel}. Choose one on desktop under Roles in Settings. Until then, Auto Inference won't start a model, and Noli doesn't fall back to another one.`}</AppText>
          ) : null}
          {!result.enabled ? (
            <AppText variant="caption" tone="muted">
              Auto Inference is off on this machine. You can still choose models by hand, and the
              comparison below still applies.
            </AppText>
          ) : null}
          {pairs.length ? (
            <>
              <View style={styles.poles}>
                {[
                  { name: "Costs least", pair: overview.cheapest },
                  { name: "Scores highest", pair: overview.smartest },
                ].map(({ name, pair }) =>
                  pair ? (
                    <Touchable
                      key={name}
                      accessibilityRole="button"
                      accessibilityState={{ selected: selection.selected === pair }}
                      accessibilityLabel={`${name}: ${describeComparisonPair(pair, EFFORT_LABEL)}`}
                      onPress={() => onSelect(pair)}
                      style={styles.pole}
                    >
                      <AppText variant="caption" tone="muted">
                        {name}
                      </AppText>
                      <View style={styles.line}>
                        <View
                          style={[styles.dot, { backgroundColor: modelColors.get(pair.model) }]}
                        />
                        <AppText
                          variant="footnote"
                          weight="semibold"
                          numberOfLines={2}
                          style={styles.grow}
                        >
                          {`${pair.name} · ${effort(pair.effort)}`}
                        </AppText>
                      </View>
                      <AppText variant="headline" weight="semibold">
                        {comparisonCost(pair.cost_per_task_micros)}
                      </AppText>
                      <AppText
                        variant="caption"
                        tone="muted"
                      >{`${comparisonScore(pair.intelligence_milli)} intelligence`}</AppText>
                    </Touchable>
                  ) : null,
                )}
              </View>
              <SegmentedControl
                segments={SCALES}
                value={scale}
                onChange={setScale}
                accessibilityLabel="Cost scale"
                testID="metrics.models.scale"
              />
              <View aria-hidden testID="metrics.models.scatter">
                <Svg width={chart.width} height={chart.height}>
                  {chart.ticks.map((tick, index) => (
                    <Line
                      key={`grid${index}`}
                      x1={chart.left}
                      x2={chart.width - chart.right}
                      y1={tick.y}
                      y2={tick.y}
                      stroke={colors.separator}
                      strokeWidth={1}
                    />
                  ))}
                  {chart.ticks.map((tick, index) => (
                    <SvgText
                      key={`i${index}`}
                      x={chart.left - 8}
                      y={tick.y + 3}
                      fontSize={10}
                      fill={colors.muted}
                      textAnchor="end"
                    >
                      {tick.intelligence}
                    </SvgText>
                  ))}
                  {chart.ticks.map((tick, index) => (
                    <SvgText
                      key={`c${index}`}
                      x={tick.x}
                      y={chart.height - chart.bottom + 16}
                      fontSize={10}
                      fill={colors.muted}
                      textAnchor="middle"
                    >
                      {tick.cost}
                    </SvgText>
                  ))}
                  <Polyline
                    points={chart.frontierPoints}
                    fill="none"
                    stroke={colors.text2}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                  />
                  {pairs.map((pair) => (
                    <Circle
                      key={comparisonPairKey(pair)}
                      cx={chart.x(pair)}
                      cy={chart.y(pair)}
                      r={pair.frontier ? 7 : 5}
                      fill={pair.estimated ? colors.screen : modelColors.get(pair.model)}
                      stroke={
                        selection.selected === pair ? colors.text : modelColors.get(pair.model)
                      }
                      strokeWidth={selection.selected === pair ? 2.5 : 1.5}
                      onPress={() => onSelect(pair)}
                    />
                  ))}
                </Svg>
              </View>
              <AppText variant="caption" tone="muted">
                {`Each effort level is its own point. Points on the dashed line give the most intelligence for their cost.${scale === "log" ? " The log scale keeps $0 at zero, and the labels show real dollar amounts." : ""}`}
              </AppText>
              {selection.selected ? (
                <Card testID="metrics.models.detail">
                  <AppText
                    variant="footnote"
                    weight="semibold"
                  >{`${selection.selected.name} · ${effort(selection.selected.effort)} effort`}</AppText>
                  <AppText
                    variant="caption"
                    tone="text2"
                  >{`${comparisonCost(selection.selected.cost_per_task_micros)} per task · ${comparisonScore(selection.selected.intelligence_milli)} intelligence`}</AppText>
                  <AppText variant="caption" tone="text2">
                    {selection.selected.frontier
                      ? "On the best-value line"
                      : "Off the best-value line"}
                  </AppText>
                  <AppText variant="caption" tone="muted">
                    {selection.selected.judge_candidate
                      ? result.enabled
                        ? "Judge can pick this for Auto Inference. The usual first-message checks still apply."
                        : "Judge could pick this, but Auto Inference is off."
                      : selection.selected.frontier
                        ? "Judge's shortlist doesn't include this option."
                        : "Another option scores higher for the same cost or less."}
                  </AppText>
                </Card>
              ) : null}
              <AppText variant="label" weight="semibold">{`All options (${pairs.length})`}</AppText>
              {pairs.map((pair) => (
                <Touchable
                  key={comparisonPairKey(pair)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: selection.selected === pair }}
                  accessibilityLabel={describeComparisonPair(pair, EFFORT_LABEL)}
                  onPress={() => onSelect(pair)}
                  style={styles.option}
                >
                  <View style={[styles.dot, { backgroundColor: modelColors.get(pair.model) }]} />
                  <View style={styles.grow}>
                    <AppText
                      variant="footnote"
                      numberOfLines={1}
                    >{`${pair.name}, ${effort(pair.effort)}`}</AppText>
                    <AppText variant="caption" tone="muted">
                      {`${pair.frontier ? "Best value" : "Available"}${pair.judge_candidate ? ", on Judge's shortlist" : ""}`}
                    </AppText>
                  </View>
                  <View style={styles.figures}>
                    <AppText variant="footnote">
                      {comparisonCost(pair.cost_per_task_micros)}
                    </AppText>
                    <AppText variant="caption" tone="muted">
                      {comparisonScore(pair.intelligence_milli)}
                    </AppText>
                  </View>
                </Touchable>
              ))}
            </>
          ) : (
            <EmptyState
              variant="card"
              title="No models to compare"
              detail="Auto Inference needs at least one model with benchmark data, and Noli doesn't guess from model names or token prices."
              testID="metrics.models.empty"
            />
          )}
          <AppText
            variant="label"
            weight="semibold"
          >{`Not compared (${result.exclusions.length})`}</AppText>
          {result.exclusions.length ? (
            result.exclusions.map((exclusion, index) => (
              <View
                key={`${exclusion.model}\u0000${exclusion.effort ?? ""}\u0000${index}`}
                style={styles.exclusion}
              >
                <AppText variant="footnote">{`${exclusion.model}${exclusion.effort ? `, ${effort(exclusion.effort)}` : ""}`}</AppText>
                <AppText variant="caption" tone="muted">
                  {exclusion.reason}
                </AppText>
              </View>
            ))
          ) : (
            <AppText variant="caption" tone="muted">
              Every available model is compared.
            </AppText>
          )}
        </>
      ) : null}
    </View>
  );
}

/** Comparison inputs that invalidate an answer: policy revision, accounts and catalogs. */
export function comparisonRevision(
  policyRevision: number | null | undefined,
  accounts:
    | readonly {
        id: string;
        provider: string;
        enabled: boolean;
        models: number;
        status: { status: string };
      }[]
    | null,
  info: ServerInfo | null,
): string {
  return JSON.stringify([
    policyRevision ?? null,
    accounts?.map((account) => [
      account.id,
      account.provider,
      account.enabled,
      account.models,
      account.status.status,
    ]) ?? null,
    Object.entries(info?.model_catalogs ?? {}).map(([profile, catalog]) => [
      profile,
      catalog?.fetched_ms,
      catalog?.auto_model_enabled,
    ]),
  ]);
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    body: { gap: SPACE.sm },
    head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
    grow: { flex: 1 },
    poles: { flexDirection: "row", gap: SPACE.sm },
    pole: {
      flex: 1,
      gap: 2,
      padding: SPACE.sm,
      borderRadius: 14,
      backgroundColor: colors.card,
    },
    line: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    dot: { width: 10, height: 10, borderRadius: 5 },
    option: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
      minHeight: 44,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.separator,
    },
    figures: { alignItems: "flex-end" },
    exclusion: { gap: 2, paddingVertical: SPACE.xxs },
  }),
);
