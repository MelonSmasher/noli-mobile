import type { AccountView, UsageRow } from "@melonsmasher/noli-contracts";
import {
  money,
  partialCostNote,
  tokens,
  totalCost,
  totalTokens,
} from "@melonsmasher/noli-presentation/metrics";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useGateway, useGateways, useInboxes, type ServerEntry } from "../../data";
import { AppText } from "../../ui/AppText";
import { EmptyState } from "../../ui/EmptyState";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { useTheme } from "../../ui/theme";
import { costFigures } from "./costs";
import { FleetRibbon } from "./FleetRibbon";
import { fleetOrder, fleetTotals, machineColors, ribbonSegments } from "./fleet";
import { agoText, count, knownTokens, knownUsd, lastKnown, latency, rangeLabel } from "./format";
import { answeringMachine, type SnapshotStore } from "./hooks";
import { useMachineFilterHeader, type MachineFilterOption } from "./MachineFilter";
import { collapseProjectRows, type UsageCheckout } from "./usage-projects";
import {
  emptyUsageState,
  UsagePageLoader,
  type GatewayReader,
  type RecentState,
  type UsagePageState,
  type UsageSelection,
} from "./usage-page";
import {
  chartBucketMs,
  selectionKey,
  usageQuery,
  type BreakdownDimension,
  type MachineFocus,
  type Period,
} from "./periods";
import { QuotaCards } from "./QuotaCards";
import { UsageChart } from "./UsageChart";
import { Breakdown, Figures, RecentRequests, TokenComposition, type Figure } from "./UsageSections";

/** Live usage ticks up to twice a second; a page refreshes at most this often. */
const LIVE_REFRESH_MS = 10_000;

export interface UsageBodyProps {
  readonly mode: "usage" | "costs";
  readonly state: UsagePageState;
  readonly recent: RecentState;
  readonly recentOpen: boolean;
  readonly onToggleRecent: () => void;
  readonly period: Period;
  readonly focus: MachineFocus | null;
  readonly onFocus: (focus: MachineFocus | null) => void;
  /** A picked machine is connected and answers for its own limits. */
  readonly focusConnected: boolean;
  /** The machine reporting current limits, when several machines are shown. */
  readonly reporter: string | null;
  /** No machine is connected. */
  readonly offline: boolean;
  readonly dimension: BreakdownDimension;
  readonly onDimension: (dimension: BreakdownDimension) => void;
  readonly accounts?: readonly Pick<AccountView, "id" | "provider" | "provider_label">[];
  readonly quotaAccounts?: readonly Pick<
    AccountView,
    "id" | "provider" | "kind" | "label" | "status"
  >[];
  readonly rawRowCount?: number;
  readonly now: number;
  readonly width: number;
}

/**
 * Usage or Costs for one selection (desktop `UsageView.svelte`): a
 * statement, the fleet ribbon with machine drill-down, figures, the trend,
 * token composition, a breakdown, recent requests, then the current plan
 * limits or credits, which don't change with the period.
 */
export function UsageBody(props: UsageBodyProps) {
  const { mode, state, period, focus, onFocus, now, width } = props;
  const { colors } = useTheme();
  const costs = mode === "costs";
  const { overview } = state;
  const totals = overview?.totals ?? null;
  const order = useMemo(() => fleetOrder(state.fleetRows), [state.fleetRows]);
  const colorOf = useMemo(() => machineColors(order, colors), [order, colors]);
  const multi = order.length > 1;

  if (props.offline && state.source === "none" && !state.loading) {
    return (
      <EmptyState
        variant="card"
        title="Machines offline"
        detail="Usage and costs appear when a machine reconnects. Nothing was saved from an earlier visit."
        testID="metrics.offline"
      />
    );
  }
  if (state.unavailable) {
    return (
      <EmptyState
        variant="card"
        title="Usage isn't available yet"
        detail="Noli records usage once a model runs."
        testID="metrics.unavailable"
      />
    );
  }

  const hasConsumption = !!totals && (totals.requests > 0 || totals.attempts > 0);
  const where = focus ? ` on ${focus.label}` : multi ? ` across ${order.length} machines` : "";
  const fleet = fleetTotals(order);
  const figures =
    totals && costs ? costFigures(totals, overview?.plan_savings ?? null, focus) : null;
  const statement = !totals
    ? costs
      ? "Costs"
      : "Usage"
    : costs
      ? money(figures!.total)
      : hasConsumption
        ? `${tokens(totalTokens(totals))} tokens${where}`
        : `No model usage${where}`;
  // money() marks no partial amount: the shared note says so, in words.
  const partial = figures ? partialCostNote(figures.total) : null;
  const range = rangeLabel(totals?.interval);
  const bucketMs = chartBucketMs(period, totals?.interval?.resolution);
  const quiet = overview?.freshness.filter((machine) => !machine.online) ?? [];
  const figureList: Figure[] = !totals
    ? []
    : costs
      ? [
          {
            label: "API charges",
            value: money(figures!.api),
            note: partialCostNote(figures!.api),
            testID: "metrics.costs.api",
          },
          {
            label: "Plan usage at API prices",
            value: money(figures!.plan),
            note: partialCostNote(figures!.plan),
            tone: "info",
            testID: "metrics.costs.plan",
          },
          ...(figures!.planCost !== null
            ? [
                { label: "Plan cost", value: figures!.planCost, testID: "metrics.costs.planCost" },
                {
                  label: "Plan value multiplier",
                  value: figures!.multiplier!,
                  tone: "info" as const,
                  testID: "metrics.costs.multiplier",
                },
              ]
            : []),
        ]
      : [
          { label: "Requests", value: count(totals.requests) },
          { label: "Attempts", value: count(totals.attempts) },
          {
            label: "Failed",
            value: count(totals.failures),
            tone: totals.failures > 0 ? "warn" : "text",
          },
          { label: "First token", value: latency(totals.ttft_p50_ms) },
          { label: "Latency", value: latency(totals.latency_p50_ms) },
        ];

  return (
    <View style={[styles.body, state.switching && styles.switching]} testID={`metrics.${mode}`}>
      {state.source === "snapshot" && state.savedMs != null ? (
        <Notice
          tone="warn"
          title={lastKnown(state.savedMs, now)}
          detail="No machine is connected. These figures are from the last time Metrics loaded."
          testID="metrics.lastKnown"
        />
      ) : null}
      <View style={styles.hero}>
        <AppText
          variant="display"
          weight="bold"
          style={styles.tabular}
          {...(partial ? { accessibilityLabel: `${statement}. ${partial}` } : {})}
          testID={`metrics.${mode}.statement`}
        >
          {statement}
        </AppText>
        {partial ? (
          <AppText variant="footnote" tone="warn" testID="metrics.costs.partial" aria-hidden>
            {partial}
          </AppText>
        ) : null}
        {totals && costs ? (
          <AppText
            variant="footnote"
            tone="text2"
          >{`API charges plus plan usage at API prices${where}`}</AppText>
        ) : null}
        {totals ? (
          <AppText
            variant="footnote"
            tone="muted"
          >{`In the last ${period.spoken}${range ? `, ${range}` : ""}`}</AppText>
        ) : state.failed.overview ? (
          <AppText
            variant="footnote"
            tone="bad"
            accessibilityRole="alert"
            testID="metrics.overview.error"
          >
            {state.failed.overview}
          </AppText>
        ) : (
          <AppText variant="footnote" tone="muted">{`Loading ${mode}…`}</AppText>
        )}
      </View>

      {!totals || hasConsumption ? (
        state.failed.fleetRows ? (
          <AppText
            variant="footnote"
            tone="bad"
            accessibilityRole="alert"
            testID="metrics.fleet.error"
          >
            {state.failed.fleetRows}
          </AppText>
        ) : multi ? (
          <View style={styles.block}>
            {costs ? (
              <>
                <FleetRibbon
                  label={focus ? "Fleet API charges" : "API charges"}
                  total={money(knownUsd(fleet.api))}
                  segments={ribbonSegments(order, "api", colorOf)}
                  picked={focus?.key ?? null}
                  onPick={(key) => pick(key)}
                  testID="metrics.ribbon.api"
                />
                <FleetRibbon
                  label={focus ? "Fleet plan usage" : "Plan usage at API prices"}
                  total={money(knownUsd(fleet.plan))}
                  segments={ribbonSegments(order, "plan", colorOf)}
                  picked={focus?.key ?? null}
                  onPick={(key) => pick(key)}
                  testID="metrics.ribbon.plan"
                />
              </>
            ) : (
              <>
                <FleetRibbon
                  label={focus ? "Fleet tokens" : "Tokens"}
                  total={tokens(knownTokens(fleet.tokens))}
                  segments={ribbonSegments(order, "tokens", colorOf)}
                  picked={focus?.key ?? null}
                  onPick={(key) => pick(key)}
                  testID="metrics.ribbon.tokens"
                />
                <FleetRibbon
                  label={focus ? "Fleet requests" : "Requests"}
                  total={count(fleet.requests)}
                  segments={ribbonSegments(order, "requests", colorOf)}
                  picked={focus?.key ?? null}
                  onPick={(key) => pick(key)}
                  testID="metrics.ribbon.requests"
                />
              </>
            )}
          </View>
        ) : null
      ) : null}

      {totals && hasConsumption ? <Figures figures={figureList} /> : null}
      {figures?.missingPrice && hasConsumption ? (
        <AppText variant="caption" tone="text2" testID="metrics.costs.missingPrice">
          {figures.missingPrice}
        </AppText>
      ) : null}
      {totals && !hasConsumption ? (
        <AppText variant="footnote" tone="text2" testID="metrics.emptyConsumption">
          {costs
            ? "Charges appear after a thread or background task calls a model."
            : "Tokens and requests appear after a thread or background task calls a model."}
        </AppText>
      ) : null}

      {!totals || hasConsumption ? (
        <>
          <View style={styles.block}>
            <AppText variant="headline" weight="semibold">
              {costs ? "Spend over time" : "Usage over time"}
            </AppText>
            {state.failed.series ? (
              <AppText
                variant="footnote"
                tone="bad"
                accessibilityRole="alert"
                testID="metrics.series.error"
              >
                {state.failed.series}
              </AppText>
            ) : (
              <UsageChart
                points={state.series}
                bucketMs={bucketMs}
                fromMs={totals?.interval?.start_ms ?? state.query?.from_ms ?? now - period.ms}
                toMs={totals?.interval?.end_ms ?? state.query?.to_ms ?? now}
                mode={mode}
                initialWidth={width}
                testID={`metrics.${mode}.trend`}
              />
            )}
          </View>
          {!costs && totals ? <TokenComposition totals={totals} /> : null}
          <Breakdown
            mode={mode}
            rows={state.rows}
            dimension={props.dimension}
            onDimension={props.onDimension}
            loading={state.filling.rows || state.filling.projects}
            error={
              [state.failed.rows, state.failed.projects].filter(Boolean).join("\n") || undefined
            }
            accounts={props.accounts}
            rawRowCount={props.rawRowCount}
          />
          {state.source === "live" ? (
            <RecentRequests
              mode={mode}
              recent={props.recent}
              open={props.recentOpen}
              onToggle={props.onToggleRecent}
              showMachine={multi && !focus}
              now={now}
            />
          ) : null}
        </>
      ) : null}

      <View style={styles.block} testID={costs ? "metrics.credits" : "metrics.limits"}>
        <AppText variant="headline" weight="semibold">
          {costs ? "Credits right now" : "Plan limits right now"}
        </AppText>
        <AppText variant="caption" tone="muted">
          {`${props.reporter && multi && !(focus && !props.focusConnected) ? `Reported by ${props.reporter}. ` : ""}These don't change with the period.`}
        </AppText>
        {focus && !props.focusConnected ? (
          <AppText
            variant="footnote"
            tone="muted"
          >{`${focus.label} isn't connected, so its ${costs ? "credits" : "plan limits"} can't be read right now.`}</AppText>
        ) : !overview ? (
          <AppText variant="footnote" tone="muted">
            {state.failed.overview
              ? `${costs ? "Credits" : "Plan limits"} can't be read right now.`
              : `Loading ${costs ? "credits" : "plan limits"}…`}
          </AppText>
        ) : (
          <QuotaCards
            accounts={overview.quota}
            accountStates={props.quotaAccounts}
            kind={costs ? "credits" : "limits"}
            now={now}
            lastKnownMs={state.source === "snapshot" ? state.savedMs : null}
          />
        )}
      </View>

      {quiet.length ? (
        <AppText variant="caption" tone="muted" testID="metrics.quiet">
          {`Waiting for ${quiet
            .map(
              (machine) =>
                `${machine.machine_label}${machine.last_event_ms ? `, last seen ${agoText(machine.last_event_ms, now)}` : ""}`,
            )
            .join("; ")}. Their newest usage appears when they reconnect.`}
        </AppText>
      ) : null}
    </View>
  );

  function pick(key: string | null) {
    const row = key ? order.find((item) => item.key === key) : null;
    onFocus(row && focus?.key !== row.key ? { key: row.key, label: row.label } : null);
  }
}

export interface UsagePanelProps {
  readonly mode: "usage" | "costs";
  readonly period: Period;
  readonly servers: readonly ServerEntry[];
  readonly read: GatewayReader;
  readonly snapshots: SnapshotStore;
  /** Metrics is on screen (and the app foregrounded): the Gateway stream may be open. */
  readonly visible: boolean;
  readonly now: number;
  readonly width: number;
}

/** Loads and shows one Usage or Costs selection through the data layer. */
export function UsagePanel({
  mode,
  period,
  servers,
  read,
  snapshots,
  visible,
  now,
  width,
}: UsagePanelProps) {
  const [focus, setFocus] = useState<MachineFocus | null>(null);
  const [dimension, setDimension] = useState<BreakdownDimension>("project");
  const [recentOpen, setRecentOpen] = useState(false);
  const [state, setState] = useState<UsagePageState | null>(null);
  const [recent, setRecent] = useState<RecentState>({ page: null, loading: false, error: "" });
  const [loader] = useState(
    () =>
      new UsagePageLoader({
        read,
        readSnapshot: (key) => snapshots.read(key),
        writeSnapshot: (machineId, key, page) => snapshots.write(machineId, key, page),
        publish: setState,
        publishRecent: setRecent,
      }),
  );
  useEffect(() => {
    loader.rebind({
      read,
      readSnapshot: (key) => snapshots.read(key),
      writeSnapshot: (machineId, key, page) => snapshots.write(machineId, key, page),
    });
  }, [loader, read, snapshots]);
  const { machineId, focusConnected } = answeringMachine(servers, focus);
  const projectInboxes = useInboxes(
    servers.map((server) => server.machineId),
    { enabled: visible && dimension === "project" },
  );
  const key = selectionKey(period.id, focus, dimension);
  const page = useMemo(() => {
    if (!state) return state;
    if (state.key !== key) {
      return { ...state, rows: [], filling: { ...state.filling, rows: true } };
    }
    if (dimension !== "project") return state;
    const checkouts: UsageCheckout[] = [];
    for (const server of servers) {
      if (!server.serverId) continue;
      for (const project of projectInboxes.get(server.machineId)?.projects ?? []) {
        checkouts.push({
          machineId: server.machineId,
          serverId: server.serverId,
          machineLabel: server.label,
          project,
        });
      }
    }
    return { ...state, rows: collapseProjectRows(state.rows, checkouts, state.projects) };
  }, [state, key, dimension, servers, projectInboxes]);
  // The answering machine's Gateway state, subscribed only while Metrics is
  // visible. Live usage, account availability and policy (plan prices) changes
  // refresh the shown page in place, at most every LIVE_REFRESH_MS.
  const gateway = useGateway(machineId ?? "", { enabled: visible && machineId !== null });
  const peerGateways = useGateways(
    servers
      .filter((server) => server.online && server.machineId !== machineId)
      .map((server) => server.machineId),
    { enabled: visible && dimension === "account" },
  );
  const accounts = useMemo(() => {
    const byId = new Map<string, AccountView>();
    for (const peer of peerGateways.values()) {
      for (const account of peer.accounts ?? []) byId.set(account.id, account);
    }
    // The answering machine is authoritative when a shared account appears on both.
    for (const account of gateway.accounts ?? []) byId.set(account.id, account);
    return [...byId.values()];
  }, [gateway.accounts, peerGateways]);
  const signal =
    gateway.live === null && gateway.accounts === null && gateway.policy === null
      ? null
      : JSON.stringify([
          gateway.live?.updated_ms ?? null,
          gateway.accounts?.map((account) => [
            account.id,
            account.enabled,
            account.status.status,
          ]) ?? null,
          gateway.policy?.revision ?? null,
        ]);

  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!visible) return;
    lastRefresh.current = Date.now();
    void loader.load(selectionAt(period, focus, dimension, machineId, Date.now()));
    return () => loader.release();
  }, [loader, visible, period, focus, dimension, machineId]);

  const seenSignal = useRef(signal);
  useEffect(() => {
    if (!visible || signal === null || seenSignal.current === signal) return;
    const first = seenSignal.current === null;
    seenSignal.current = signal;
    // The stream's first values arrive with the page's own first load.
    if (first) return;
    const wait = Math.max(0, lastRefresh.current + LIVE_REFRESH_MS - Date.now());
    const timer = setTimeout(() => {
      lastRefresh.current = Date.now();
      void loader.load(selectionAt(period, focus, dimension, machineId, Date.now()), true);
    }, wait);
    return () => clearTimeout(timer);
  }, [loader, visible, signal, period, focus, dimension, machineId]);

  const toggleRecent = () => {
    const open = !recentOpen;
    setRecentOpen(open);
    loader.setRecentOpen(open);
  };

  const fleetRows = state?.fleetRows;
  const order = useMemo(() => fleetOrder(fleetRows ?? []), [fleetRows]);
  useMachineFilterHeader(
    useMemo(
      () =>
        order.length > 1
          ? {
              options: usageFilterOptions(order, mode),
              picked: focus?.key ?? null,
              onPick: (key: string | null) => {
                const row = order.find((item) => item.key === key);
                setFocus(row ? { key: row.key, label: row.label } : null);
              },
              allLabel: "All machines",
              testID: "metrics.machines",
            }
          : null,
      [order, mode, focus],
    ),
  );

  const reporter = servers.find((server) => server.machineId === machineId)?.label ?? null;
  return (
    <UsageBody
      mode={mode}
      state={page ?? { ...emptyUsageState(key), loading: true }}
      recent={recent}
      recentOpen={recentOpen}
      onToggleRecent={toggleRecent}
      period={period}
      focus={focus}
      onFocus={setFocus}
      focusConnected={focusConnected}
      reporter={reporter}
      offline={machineId === null}
      dimension={dimension}
      onDimension={setDimension}
      accounts={accounts}
      quotaAccounts={gateway.accounts ?? undefined}
      rawRowCount={state?.key === key ? state.rows.length : 0}
      now={now}
      width={width}
    />
  );
}

/**
 * The machine filter's rows for Usage or Costs: each machine with its tokens
 * or combined charges, a partial amount saying so.
 */
export function usageFilterOptions(
  order: readonly UsageRow[],
  mode: "usage" | "costs",
): MachineFilterOption[] {
  return order.map((row) => {
    const cost = mode === "costs" ? totalCost(row.totals) : null;
    const amount = cost ? money(cost) : tokens(totalTokens(row.totals));
    const note = cost ? partialCostNote(cost) : null;
    return { key: row.key, label: row.label, subtitle: note ? `${amount}. ${note}` : amount };
  });
}

function selectionAt(
  period: Period,
  focus: MachineFocus | null,
  dimension: BreakdownDimension,
  machineId: string | null,
  at: number,
): UsageSelection {
  return {
    key: selectionKey(period.id, focus, dimension),
    machineId,
    query: usageQuery(period, at, focus),
    bucket: period.bucket,
    dimension,
  };
}

const styles = StyleSheet.create({
  body: { gap: SPACE.lg },
  switching: { opacity: 0.55 },
  hero: { gap: SPACE.xxs },
  block: { gap: SPACE.sm },
  tabular: { fontVariant: ["tabular-nums"] },
});
