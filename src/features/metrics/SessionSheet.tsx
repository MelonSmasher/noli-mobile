import type { LiveState, SubagentInfo, UsageTotals } from "@melonsmasher/noli-contracts";
import { compactNumber, money } from "@melonsmasher/noli-presentation/metrics";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { EffortBrain } from "../../brand";
import { useGateway, useServer, useThread } from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { NotPairedState } from "../../screens/NotPairedState";
import type { ThreadParams } from "../../screens/ThreadScreen";
import { AppText } from "../../ui/AppText";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { RADII, SPACE } from "../../ui/metrics";
import { SheetScreen } from "../../ui/Screen";
import { makeStyles, useTheme } from "../../ui/theme";
import { JobsSection } from "../agents/JobsSection";
import { lastKnown } from "./format";
import { useMinuteClock } from "./hooks";
import { sessionStatistics } from "./session";

export interface SessionSheetParams extends ThreadParams {
  /** The child (sub-agent) open in the conversation, if any. */
  readonly child?: string;
}

/**
 * Session sheet: the desktop status bar relocated.
 * Statistics need the thread's live session and the
 * machine's Gateway stream, which is open only while this sheet is visible.
 * With no pairing the sheet shows where the thread lives and why the rest is
 * unavailable.
 */
export function SessionSheetScreen({ route }: StaticScreenProps<SessionSheetParams>) {
  const navigation = useNavigation();
  const { machine, thread, child } = route.params;
  const server = useServer(machine);
  return (
    <SheetScreen title="Session" onClose={() => navigation.goBack()} testID="session.sheet">
      <ListSection title="Thread">
        <ListRow label="Machine" detail={server?.label ?? machine} detailTestID="session.machine" />
        <ListRow label="Thread ID" detail={thread} detailMono detailTestID="session.thread" />
      </ListSection>
      {server ? (
        <>
          <SessionStatisticsSection
            machineId={machine}
            threadId={thread}
            childId={child ?? null}
            online={server.online}
            serverId={server.serverId}
          />
          <SessionJobs machineId={machine} threadId={thread} />
        </>
      ) : (
        <NotPairedState machine={machine} subject="its session" testID="session.unavailable" />
      )}
    </SheetScreen>
  );
}

/** Background jobs belong to the session, so a child's sheet lists the same ones. */
function SessionJobs({
  machineId,
  threadId,
}: {
  readonly machineId: string;
  readonly threadId: string;
}) {
  const visible = useRouteVisible();
  return <JobsSection machineId={machineId} threadId={threadId} enabled={visible} />;
}

interface Seen {
  /** Machine, thread and server the figures belong to. */
  readonly key: string;
  readonly live: LiveState | null;
  readonly liveAt: number;
  readonly ledger: UsageTotals | null;
  readonly ledgerAt: number;
}

const unseen = (key: string): Seen => ({ key, live: null, liveAt: 0, ledger: null, ledgerAt: 0 });

function SessionStatisticsSection({
  machineId,
  threadId,
  childId,
  online,
  serverId,
}: {
  readonly machineId: string;
  readonly threadId: string;
  readonly childId: string | null;
  readonly online: boolean;
  /** The server answering for the machine; a new one (reset, reinstall) starts over. */
  readonly serverId: string | null;
}) {
  const visible = useRouteVisible();
  const now = useMinuteClock();
  const window = useThread(machineId, threadId, { enabled: visible });
  const gateway = useGateway(machineId, { enabled: visible && online });
  // Both slots keep their last values after a disconnect or while a stream
  // reopens; only a live stream on a connected machine is current. Before
  // the sheet has seen current figures they read as loading (offline: "—").
  // Once it has, a pause never steps them back to "—": the sheet keeps the
  // last figures it showed, dated as last known, never as live.
  const sessionLive = online && window.liveness === "live";
  // Any Gateway item makes the stream live; the ledger is current only once
  // its usage payload has arrived (accounts or policy can come first).
  const ledgerLive = online && gateway.liveness === "live" && gateway.live !== null;
  const currentLedger = ledgerLive
    ? (gateway.live?.threads.find((usage) => usage.thread_id === threadId)?.totals ?? null)
    : null;
  // Remembered figures belong to one machine, thread and server: a replaced
  // or reset server never inherits the old one's model or spending.
  const key = `${machineId}\u0000${threadId}\u0000${serverId ?? ""}`;
  const [stored, setSeen] = useState<Seen>(() => unseen(key));
  const seen = stored.key === key ? stored : unseen(key);
  // Remembered during render (React's "storing information from previous renders").
  if (stored.key !== key) setSeen(seen);
  if (sessionLive && window.live && window.live !== seen.live) {
    setSeen({ ...seen, live: window.live, liveAt: now });
  }
  if (currentLedger && currentLedger !== seen.ledger) {
    setSeen({ ...seen, ledger: currentLedger, ledgerAt: now });
  }
  const sessionStale = !sessionLive && seen.live !== null;
  const ledgerStale = !ledgerLive && seen.ledger !== null;
  const live = sessionLive ? window.live : sessionStale ? seen.live : null;
  const ledger = ledgerLive ? currentLedger : ledgerStale ? seen.ledger : null;
  const child = childId ? (live?.subagents.find((agent) => agent.id === childId) ?? null) : null;
  return (
    <SessionStatistics
      live={live}
      child={child}
      childSelected={childId !== null}
      ledger={ledger}
      availability={
        sessionLive ? "current" : sessionStale ? "stale" : online ? "loading" : "offline"
      }
      online={online}
      staleSinceMs={sessionStale ? seen.liveAt : null}
      ledgerLoading={online && !ledgerLive && !ledgerStale && gateway.liveness !== "failed"}
      ledgerStaleSinceMs={ledgerStale && sessionLive ? seen.ledgerAt : null}
      now={now}
    />
  );
}

export interface SessionStatisticsProps {
  readonly live: LiveState | null;
  readonly child: SubagentInfo | null;
  readonly childSelected: boolean;
  readonly ledger: UsageTotals | null;
  /**
   * `current`: the machine is connected and the session stream live.
   * `loading`: connected, the stream not live yet; figures are on their way.
   * `stale`: not current, but this sheet showed these figures; they are
   *   dated as last known (`staleSinceMs`), never presented as live.
   * `offline`: disconnected before any figures were seen; nothing is shown.
   */
  readonly availability: "current" | "loading" | "stale" | "offline";
  /** The machine is connected (the footer says so when it isn't). */
  readonly online?: boolean;
  /** When the stale figures were last current. */
  readonly staleSinceMs?: number | null;
  /** The Gateway ledger, which prices Noli-managed models, is still on its way. */
  readonly ledgerLoading?: boolean;
  /** The ledger-priced cost is a last-known value from this time (session otherwise current). */
  readonly ledgerStaleSinceMs?: number | null;
  readonly now?: number;
}

const LOADING = "Loading…";

/** Combined cost, throughput, context, model and effort (desktop `SessionStatistics.svelte`). */
export function SessionStatistics({
  live,
  child,
  childSelected,
  ledger,
  availability,
  online = availability !== "offline",
  staleSinceMs = null,
  ledgerLoading = false,
  ledgerStaleSinceMs = null,
  now = 0,
}: SessionStatisticsProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const stats = sessionStatistics({ live, child, childSelected, ledger });
  const context = stats.context;
  const tone =
    context && context.percent >= 90
      ? colors.bad
      : context && context.percent >= 70
        ? colors.warn
        : colors.accent;
  const loading = availability === "loading";
  const costLoading = loading || (stats.costFromLedger && ledgerLoading);
  const costStale = stats.costFromLedger && ledgerStaleSinceMs !== null;
  const staleNote =
    availability === "stale" && staleSinceMs !== null ? lastKnown(staleSinceMs, now) : null;
  const usage = loading
    ? "Context usage loading"
    : context
      ? `${compactNumber(context.tokens)} / ${compactNumber(context.window)} context tokens`
      : "Context usage unavailable";
  return (
    <ListSection
      title={childSelected ? stats.scope : "Statistics"}
      footer={
        !online
          ? `The machine is offline.${staleNote ? ` ${staleNote}.` : " Statistics show again when it reconnects and the session reports in."}`
          : staleNote
            ? `${staleNote}. Waiting for the session to report again.`
            : undefined
      }
      testID="session.statistics"
    >
      <StatRow
        label="Cost"
        description={
          costLoading
            ? undefined
            : costStale
              ? `${stats.costDetail} · ${lastKnown(ledgerStaleSinceMs!, now)}`
              : stats.costDetail
        }
        value={costLoading ? LOADING : money(stats.cost.total)}
        testID="session.cost"
      />
      <StatRow
        label="Throughput"
        value={
          loading
            ? LOADING
            : `${stats.tokensPerSecond == null ? "—" : stats.tokensPerSecond.toFixed(1)} tok/s`
        }
        testID="session.rate"
      />
      <View
        style={styles.context}
        accessible
        accessibilityLabel={`Context: ${usage}${stats.compaction ? `. ${stats.compaction.label}` : ""}`}
        testID="session.context"
      >
        <View style={styles.line}>
          <AppText variant="body">Context</AppText>
          <AppText variant="footnote" tone="text2" style={styles.tabular}>
            {loading
              ? LOADING
              : context
                ? `${Math.round(context.percent)}% of ${compactNumber(context.window).toUpperCase()}`
                : "—"}
          </AppText>
        </View>
        <View style={styles.track} aria-hidden>
          <View
            style={[styles.fill, { width: `${context?.percent ?? 0}%`, backgroundColor: tone }]}
          />
          {stats.compaction ? (
            <View
              style={[styles.marker, { left: `${stats.compaction.percent}%` }]}
              testID="session.compaction"
            />
          ) : null}
        </View>
        <AppText variant="caption" tone="muted">
          {stats.compaction ? stats.compaction.label : usage}
        </AppText>
      </View>
      <StatRow label="Model" value={loading ? LOADING : stats.model.label} testID="session.model" />
      <StatRow
        label="Effort"
        value={loading ? LOADING : stats.effortLabel}
        accessory={
          loading ? undefined : <EffortBrain level={stats.effort ?? "unavailable"} compact />
        }
        testID="session.effort"
      />
    </ListSection>
  );
}

/** What VoiceOver/TalkBack say for a figure: the shown text, with "—" read as words. */
export function spokenFigure(text: string): string {
  return text.replace(/—/g, "not known");
}

/**
 * One statistic: the shown value and the spoken label are built from the
 * same strings, so they can't disagree.
 */
function StatRow({
  label,
  value,
  description,
  accessory,
  testID,
}: {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
  readonly accessory?: ReactNode;
  readonly testID: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={spokenFigure(
        `${label}: ${value}${description ? `. ${description}` : ""}`,
      )}
      testID={`${testID}.row`}
    >
      <ListRow
        label={label}
        description={description}
        detail={value}
        accessory={accessory}
        detailTestID={testID}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    context: { gap: SPACE.xs, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
    line: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
    tabular: { fontVariant: ["tabular-nums"] },
    track: {
      height: 6,
      borderRadius: RADII.pill,
      backgroundColor: colors.card,
      overflow: "visible",
    },
    fill: { height: "100%", borderRadius: RADII.pill },
    marker: {
      position: "absolute",
      top: -3,
      width: 2,
      height: 12,
      marginLeft: -1,
      backgroundColor: colors.text,
    },
  }),
);
