import type { RequestPage, UsageTotals } from "@melonsmasher/noli-contracts";
import {
  money,
  partialCostNote,
  tokens,
  totalTokens,
} from "@melonsmasher/noli-presentation/metrics";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText, type TextTone } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { RADII, SPACE } from "../../ui/metrics";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { makeStyles, useTheme } from "../../ui/theme";
import { ProviderBadge } from "../composer/session/ProviderBadge";
import { ProjectUsageIcon } from "./ProjectUsageIcon";
import {
  costMax,
  costOrder,
  moneyBar,
  TOP_ROWS,
  tokenBar,
  tokenComposition,
  tokenMax,
  usageOrder,
  type BarState,
} from "./breakdown";
import { rowIdentity, type BreakdownAccount } from "./breakdown-identity";
import { agoText, count, latency } from "./format";
import { BREAKDOWN_LIMIT, DIMENSIONS, type BreakdownDimension } from "./periods";
import type { RecentState } from "./usage-page";
import type { ProjectUsageRow } from "./usage-projects";

export interface Figure {
  readonly label: string;
  readonly value: string;
  readonly tone?: TextTone;
  /** The shared partial-cost wording when `value` is an amount that leaves costs out. */
  readonly note?: string | null;
  readonly testID?: string;
}

/** Headline figures under the statement: label above, tabular value below. */
export function Figures({ figures }: { readonly figures: readonly Figure[] }) {
  const styles = useStyles();
  return (
    <View style={styles.figures}>
      {figures.map((figure) => (
        <View
          key={figure.label}
          style={styles.figure}
          accessible
          accessibilityLabel={`${figure.label}: ${figure.value}${figure.note ? `. ${figure.note}` : ""}`}
        >
          <AppText variant="caption" tone="muted" numberOfLines={1}>
            {figure.label}
          </AppText>
          <AppText
            variant="headline"
            weight="semibold"
            tone={figure.tone ?? "text"}
            style={styles.tabular}
            testID={figure.testID}
          >
            {figure.value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

/** A thin bar: hatched outline when unavailable, softened fill when approximate. */
export function Bar({ state, color }: { readonly state: BarState; readonly color: string }) {
  const styles = useStyles();
  return (
    <View
      style={[styles.track, state.unavailable ? styles.unknownTrack : styles.knownTrack]}
      aria-hidden
    >
      {state.unavailable ? null : (
        <View
          style={[
            styles.fill,
            { width: `${Math.max(0, Math.min(1, state.fraction)) * 100}%`, backgroundColor: color },
            state.approximate && styles.approximate,
          ]}
        />
      )}
    </View>
  );
}

/** Where the tokens went (desktop `TokenComposition.svelte`). */
export function TokenComposition({ totals }: { readonly totals: UsageTotals }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { parts, meaningful, complete } = tokenComposition(totals);
  const color = {
    input: colors.accent,
    output: colors.info,
    "cache-read": colors.muted,
    "cache-write": colors.warn,
  };
  const percent = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
  return (
    <View style={styles.block} testID="metrics.composition">
      <View style={styles.blockHead}>
        <AppText variant="label" weight="semibold">
          Where the tokens went
        </AppText>
        {meaningful ? (
          <AppText variant="caption" tone="muted">
            {complete ? "Share of all tokens" : "Share of known tokens"}
          </AppText>
        ) : null}
      </View>
      {meaningful ? (
        <View style={styles.composition} aria-hidden>
          {parts.map((part) =>
            part.share ? (
              <View
                key={part.key}
                style={[
                  { flexGrow: part.share, flexBasis: 0, backgroundColor: color[part.key] },
                  part.approximate && styles.approximate,
                ]}
              />
            ) : null,
          )}
        </View>
      ) : null}
      <View style={styles.figures}>
        {parts.map((part) => (
          <View key={part.key} style={styles.figure}>
            <View style={styles.legend}>
              <View style={[styles.swatch, { backgroundColor: color[part.key] }]} />
              <AppText variant="caption" tone="muted">
                {part.label}
              </AppText>
            </View>
            <AppText variant="footnote" weight="semibold" style={styles.tabular}>
              {tokens(part.value)}
              {part.share != null ? (
                <AppText
                  variant="caption"
                  tone="muted"
                >{`  ${percent.format(part.share * 100)}%`}</AppText>
              ) : null}
            </AppText>
          </View>
        ))}
      </View>
      <AppText variant="caption" tone="muted">
        {`Reasoning used ${tokens(totals.reasoning)}. Output already includes it.`}
      </AppText>
    </View>
  );
}

export interface BreakdownProps {
  readonly mode: "usage" | "costs";
  readonly rows: readonly ProjectUsageRow[];
  readonly dimension: BreakdownDimension;
  readonly onDimension: (dimension: BreakdownDimension) => void;
  readonly loading: boolean;
  readonly error: string | undefined;
  /** Gateway accounts by id: account rows show their provider; absent means unavailable. */
  readonly accounts?: readonly BreakdownAccount[];
  /** Count before project collapsing, so the ledger cap stays visible. */
  readonly rawRowCount?: number;
}

/** Breakdown by model, provider, project or account: usage ranks by requests, costs by API charges. */
export function Breakdown({
  mode,
  rows,
  dimension,
  onDimension,
  loading,
  error,
  accounts,
  rawRowCount = rows.length,
}: BreakdownProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [showAll, setShowAll] = useState(false);
  const costs = mode === "costs";
  const ordered = costs ? costOrder(rows) : usageOrder(rows);
  const visible = ordered.slice(0, showAll ? ordered.length : TOP_ROWS);
  const label = DIMENSIONS.find((item) => item.value === dimension)?.label ?? "Models";
  const tokenScale = tokenMax(rows);
  const moneyScale = costMax(rows);
  return (
    <View style={styles.block} testID={`metrics.${mode}.breakdown`}>
      <View style={styles.blockHead}>
        <AppText variant="headline" weight="semibold">{`By ${label.toLowerCase()}`}</AppText>
        <AppText variant="caption" tone="muted">
          {costs ? "Sorted by API charges." : "Sorted by requests. Bars show tokens."}
        </AppText>
      </View>
      <SegmentedControl
        segments={DIMENSIONS}
        value={dimension}
        onChange={(next) => {
          setShowAll(false);
          onDimension(next);
        }}
        accessibilityLabel="Break down by"
        testID="metrics.dimension"
      />
      {error ? (
        <AppText
          variant="footnote"
          tone="bad"
          accessibilityRole="alert"
          testID="metrics.breakdown.error"
        >
          {error}
        </AppText>
      ) : null}
      {visible.length === 0 && !error ? (
        <AppText variant="footnote" tone="muted">
          {loading ? `Loading ${label.toLowerCase()}…` : "Nothing recorded for this period."}
        </AppText>
      ) : null}
      {visible.map((row) => {
        const api = row.totals.api_charges_usd;
        const plan = row.totals.subscription_value_usd;
        const token = totalTokens(row.totals);
        const note = costs ? partialCostNote(api, plan) : null;
        const identity = rowIdentity(dimension, row, accounts);
        return (
          <View
            key={row.key}
            style={styles.row}
            accessible
            accessibilityLabel={
              costs
                ? `${identity.spoken}: ${money(api)} API charges, ${money(plan)} plan usage at API prices${note ? `. ${note}` : ""}`
                : `${identity.spoken}: ${tokens(token)} tokens, ${row.totals.requests} requests, ${row.totals.attempts} attempts`
            }
          >
            <View style={styles.rowHead}>
              <View style={styles.identity}>
                {dimension === "project" ? <ProjectUsageIcon row={row} /> : null}
                {identity.icon ? <ProviderBadge provider={identity.icon} size={16} /> : null}
                <View style={styles.name}>
                  <AppText variant="footnote" numberOfLines={1}>
                    {identity.title}
                  </AppText>
                  {identity.provider ? (
                    <AppText variant="caption" tone="text2" numberOfLines={1}>
                      {identity.provider}
                    </AppText>
                  ) : null}
                </View>
              </View>
              {costs ? (
                <>
                  <AppText variant="footnote" style={styles.tabular}>
                    {money(api)}
                  </AppText>
                  <AppText variant="footnote" tone="info" style={styles.tabular}>
                    {money(plan)}
                  </AppText>
                </>
              ) : (
                <>
                  <AppText variant="footnote" style={styles.tabular}>
                    {tokens(token)}
                  </AppText>
                  <AppText variant="footnote" tone="text2" style={styles.tabular}>
                    {count(row.totals.requests)}
                  </AppText>
                </>
              )}
            </View>
            {costs ? (
              <View style={styles.bars}>
                <Bar state={moneyBar(api, moneyScale)} color={colors.accent} />
                <Bar state={moneyBar(plan, moneyScale)} color={colors.info} />
              </View>
            ) : (
              <Bar state={tokenBar(row.totals, tokenScale)} color={colors.accent} />
            )}
          </View>
        );
      })}
      {costs && visible.length ? (
        <View style={styles.legendRow}>
          <View style={styles.legend}>
            <View style={[styles.swatch, { backgroundColor: colors.accent }]} />
            <AppText variant="caption" tone="text2">
              API charges
            </AppText>
          </View>
          <View style={styles.legend}>
            <View style={[styles.swatch, { backgroundColor: colors.info }]} />
            <AppText variant="caption" tone="text2">
              Plan usage at API prices
            </AppText>
          </View>
        </View>
      ) : null}
      {!costs && visible.length ? (
        <AppText variant="caption" tone="muted">
          Columns: tokens, then requests.
        </AppText>
      ) : null}
      {rows.length > TOP_ROWS ? (
        <Button
          label={
            showAll
              ? `Show top ${TOP_ROWS}`
              : `Show all ${count(rows.length)} ${label.toLowerCase()}`
          }
          tone="neutral"
          onPress={() => setShowAll(!showAll)}
          testID="metrics.breakdown.showAll"
        />
      ) : null}
      {rawRowCount >= BREAKDOWN_LIMIT ? (
        <AppText variant="caption" tone="muted">
          {`The ledger returned its limit of ${count(BREAKDOWN_LIMIT)} groups. Quieter groups may be missing here, but totals include all recorded usage.`}
        </AppText>
      ) : null}
    </View>
  );
}

export interface RecentRequestsProps {
  readonly mode: "usage" | "costs";
  readonly recent: RecentState;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Name each request's machine (fleet view with several machines). */
  readonly showMachine: boolean;
  readonly now: number;
}

/** The latest requests of the period; detail is kept for 90 days. */
export function RecentRequests({
  mode,
  recent,
  open,
  onToggle,
  showMachine,
  now,
}: RecentRequestsProps) {
  const styles = useStyles();
  const costs = mode === "costs";
  const page: RequestPage | null = recent.page;
  return (
    <View style={styles.block}>
      <Button
        label={`${open ? "Hide" : "Show"} ${costs ? "recent charges" : "recent requests"}`}
        tone="neutral"
        onPress={onToggle}
        testID="metrics.recent.toggle"
      />
      {open ? (
        recent.error ? (
          <AppText variant="footnote" tone="bad" accessibilityRole="alert">
            {recent.error}
          </AppText>
        ) : !page ? (
          <AppText variant="footnote" tone="muted">
            Loading requests…
          </AppText>
        ) : (
          <View testID={`metrics.${mode}.recent`}>
            <AppText variant="caption" tone="muted">
              {page.rows.length
                ? `The latest ${page.rows.length} requests in this period. Noli keeps request detail for 90 days.${page.next ? " Older requests aren't shown." : ""}`
                : "No request detail for this period."}
            </AppText>
            {page.rows.map((request, index) => {
              const what = request.thread_label ?? request.component_label ?? "Request";
              return (
                <View key={index} style={styles.request} accessible>
                  <View style={styles.rowHead}>
                    <AppText variant="footnote" numberOfLines={1} style={styles.name}>
                      {what}
                    </AppText>
                    <AppText variant="caption" tone="muted">
                      {agoText(request.at_ms, now)}
                    </AppText>
                  </View>
                  <AppText variant="caption" tone="muted" numberOfLines={1}>
                    {[
                      request.model_label,
                      request.account_label,
                      showMachine ? request.machine_label : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </AppText>
                  <AppText variant="caption" tone={request.totals.failures > 0 ? "warn" : "text2"}>
                    {costs
                      ? [
                          `${money(request.totals.api_charges_usd)} API charges`,
                          `${money(request.totals.subscription_value_usd)} at API prices`,
                          partialCostNote(
                            request.totals.api_charges_usd,
                            request.totals.subscription_value_usd,
                          ),
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : `${tokens(totalTokens(request.totals))} tokens · ${latency(request.totals.latency_p50_ms)} median latency · ${request.status_label}${
                          request.totals.failures > 0
                            ? ` · ${request.totals.failures} failed attempts`
                            : ""
                        }`}
                    {request.attempts.length > 1 ? ` · ${request.attempts.length} tries` : ""}
                  </AppText>
                </View>
              );
            })}
          </View>
        )
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    block: { gap: SPACE.sm },
    blockHead: { gap: SPACE.xxs },
    figures: { flexDirection: "row", flexWrap: "wrap", rowGap: SPACE.sm },
    figure: { width: "33.33%", gap: 2, paddingRight: SPACE.xs },
    tabular: { fontVariant: ["tabular-nums"] },
    track: { height: 6, borderRadius: 3, overflow: "hidden" },
    knownTrack: { backgroundColor: colors.groupedSection },
    unknownTrack: { borderWidth: 1, borderStyle: "dashed", borderColor: colors.borderStrong },
    fill: { height: "100%", borderRadius: 3 },
    approximate: { opacity: 0.55 },
    composition: { flexDirection: "row", height: 10, borderRadius: RADII.pill, overflow: "hidden" },
    legend: { flexDirection: "row", alignItems: "center", gap: 6 },
    legendRow: { flexDirection: "row", gap: SPACE.md },
    swatch: { width: 8, height: 8, borderRadius: 2 },
    row: {
      gap: SPACE.xxs + 2,
      paddingVertical: SPACE.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.separator,
    },
    rowHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
    identity: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    name: { flex: 1, minWidth: 0 },
    bars: { gap: 3 },
    request: {
      gap: 2,
      paddingVertical: SPACE.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.separator,
    },
  }),
);
