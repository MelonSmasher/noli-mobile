import type { SubagentInfo } from "@melonsmasher/noli-contracts";
import { compactNumber } from "@melonsmasher/noli-presentation/metrics";
import {
  SUBAGENT_STATUS,
  agentDetail,
  agentStartMs,
  agentStatus,
  agentTitle,
  agentTotals,
  agentTree,
  groupStatus,
  groupTiming,
  isActive,
  reportPreview,
  statusCounts,
  statusLabel,
  statusSummary,
  structuredReport,
  type SubagentIdentity,
  type WakeStatus,
} from "@melonsmasher/noli-presentation/timeline";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { SubagentAvatar } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { MONO } from "../../../ui/typography";
import { rootLive, useConversationEnvironment } from "../conversation-context";
import { Markdown } from "../markdown/Markdown";
import { ActivityIcon, Caret, DisclosureHead, LABEL_INSET, RowHead } from "../parts";
import { useDisclosure } from "../state/timeline-state";
import { clockTime, duration } from "./format";

/** A child's report: structured fields when it returned JSON, else Markdown (desktop SubagentReport). */
export function SubagentReport({ source }: { readonly source: string }) {
  const report = structuredReport(source);
  if (!report) return <Markdown source={source} variant="footnote" />;
  return (
    <View style={styles.fields}>
      {Object.entries(report).map(([name, value]) => (
        <View key={name} style={styles.field}>
          <AppText variant="caption" tone="muted" weight="semibold">
            {name}
          </AppText>
          {typeof value === "string" ? (
            <Markdown source={value} variant="footnote" />
          ) : value !== null && typeof value === "object" ? (
            <AppText variant="caption" selectable style={{ fontFamily: MONO.fontFamily }}>
              {JSON.stringify(value, null, 2)}
            </AppText>
          ) : (
            <AppText variant="footnote" selectable>
              {value === null ? "null" : String(value)}
            </AppText>
          )}
        </View>
      ))}
    </View>
  );
}

/** Elapsed time of a running agent ticking each second; a finished one shows its duration. */
export function Elapsed({
  start,
  durationMs,
  active,
}: {
  readonly start: number | null;
  readonly durationMs: number;
  readonly active: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || start === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, start]);
  const ms = active && start !== null ? Math.max(0, now - start) : durationMs;
  if (!ms) return null;
  return (
    <AppText variant="caption" tone="muted" mono>
      {duration(ms)}
    </AppText>
  );
}

export interface SubagentCardProps {
  /** The launch's identity; progress comes from the live roster. */
  readonly agent: SubagentIdentity;
  readonly notification?: { status: WakeStatus; createdMs: number; report?: string };
  readonly compact?: boolean;
}

/** A wake card reports how the run ended (desktop SubagentCard `WAKE`). */
const WAKE: Readonly<Record<WakeStatus, string>> = {
  done: "Finished its work",
  failed: "Failed",
  stopped: "Was stopped",
};

/**
 * One sub-agent (desktop SubagentCard.svelte): its avatar in the icon
 * column, title, type, detail and elapsed time, one status glyph in the
 * trailing slot; tapping opens its thread. A finished agent's report opens
 * below. Timeline rows keep only the launch's identity, so the card reads
 * the agent's progress from the live roster; an agent no longer in it is
 * shown by its id with an unknown status, as on desktop.
 */
export function SubagentCard({
  agent: identity,
  notification,
  compact = false,
}: SubagentCardProps) {
  const { colors } = useTheme();
  const { live, openAgent, agents: all } = useConversationEnvironment();
  const [reportOpen, setReportOpen] = useDisclosure(
    `report:${identity.id}:${notification?.createdMs ?? ""}`,
  );
  const agent = all.find((current) => current.id === identity.id);
  const rootIsLive = rootLive(live);
  const status = agent ? agentStatus(agent, rootIsLive) : "unknown";
  const active = isActive(status);
  const finished = status === "done" || status === "failed" || status === "stopped";
  const title = agent ? agentTitle(agent) : identity.id;
  const report = notification?.report ?? null;
  const detail = agent ? agentDetail(agent, report, rootIsLive) : "";
  // A wake card reports how the run ended; a launch card, where the agent is now.
  const glyph = notification
    ? { kind: SUBAGENT_STATUS[notification.status], label: WAKE[notification.status] }
    : { kind: SUBAGENT_STATUS[status], label: statusLabel(status) };
  const kind =
    identity.kind === "main" || identity.kind === "sub" || identity.kind === "advisor"
      ? identity.kind
      : "unknown";
  return (
    <View
      style={[
        styles.card,
        { borderColor: colors.border, backgroundColor: colors.card },
        compact && styles.compact,
      ]}
    >
      <RowHead
        icon={
          <SubagentAvatar
            name={identity.agent}
            id={identity.id}
            kind={kind}
            size={compact ? 22 : 24}
            testID={`agent.${identity.id}.avatar`}
          />
        }
        status={glyph}
        caret={!!openAgent}
        {...(openAgent ? { onPress: () => openAgent(identity.id) } : {})}
        accessibilityLabel={openAgent ? `Open ${title}` : title}
        accessibilityHint={`${glyph.label}${detail ? `. ${detail}` : ""}`}
        style={styles.row}
        testID={`agent.${identity.id}`}
      >
        <View style={styles.text}>
          <View style={styles.titleLine}>
            <AppText variant="footnote" weight="semibold" numberOfLines={1} style={styles.shrink}>
              {title}
            </AppText>
            {identity.agent && identity.agent !== title ? (
              <AppText variant="caption" tone="muted" numberOfLines={1}>
                {`· ${identity.agent}`}
              </AppText>
            ) : null}
          </View>
          {detail ? (
            <AppText
              variant="caption"
              tone={status === "failed" ? "bad" : "text2"}
              numberOfLines={2}
            >
              {detail}
            </AppText>
          ) : null}
        </View>
        {notification ? (
          <AppText variant="caption" tone="muted">
            {clockTime(notification.createdMs)}
          </AppText>
        ) : agent ? (
          <Elapsed start={agentStartMs(agent)} durationMs={agent.duration_ms} active={active} />
        ) : null}
      </RowHead>
      {finished && !compact ? (
        <>
          <DisclosureHead
            open={reportOpen}
            onToggle={() => setReportOpen(!reportOpen)}
            accessibilityLabel="Report"
            style={styles.reportHead}
          >
            <Caret open={reportOpen} />
            <AppText variant="caption" tone="text2" weight="medium">
              Report
            </AppText>
            {!reportOpen && report && reportPreview(report) !== detail ? (
              <AppText variant="caption" tone="muted" numberOfLines={1} style={styles.shrink}>
                {reportPreview(report)}
              </AppText>
            ) : null}
          </DisclosureHead>
          {reportOpen ? (
            <View style={styles.report}>
              {report ? (
                <SubagentReport source={report} />
              ) : (
                <AppText variant="caption" tone="muted">
                  No report in this conversation. Open the agent to read its output.
                </AppText>
              )}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** Most member avatars a group's header stacks before "+N" (T3 `TimelineV2EventRow`). */
const STACKED_AVATARS = 3;
const AVATAR = 20;

/** Up to three members' avatars, overlapping, then "+N" for the rest (T3's subagent group). */
function AvatarStack({
  agents,
  testID,
}: {
  readonly agents: readonly SubagentInfo[];
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const extra = agents.length - STACKED_AVATARS;
  return (
    <View style={styles.stack} aria-hidden testID={testID}>
      {agents.slice(0, STACKED_AVATARS).map((agent, index) => (
        <View
          key={agent.id}
          style={[
            styles.stacked,
            { borderColor: colors.card, zIndex: STACKED_AVATARS - index },
            index > 0 && styles.overlap,
          ]}
        >
          <SubagentAvatar
            name={agent.agent}
            id={agent.id}
            kind={
              agent.kind === "main" || agent.kind === "sub" || agent.kind === "advisor"
                ? agent.kind
                : "unknown"
            }
            size={AVATAR}
          />
        </View>
      ))}
      {extra > 0 ? (
        <AppText variant="micro" tone="muted" mono style={styles.more}>
          {`+${extra}`}
        </AppText>
      ) : null}
    </View>
  );
}

/**
 * Several launches at once (desktop SubagentGroupCard.svelte, T3's subagent
 * group): the layers icon, up to three stacked avatars and "+N", "N
 * subagents (M nested)" with tool totals, the status summary in words (info
 * while a member works, danger once one failed) and elapsed time. The
 * group's one glyph (`groupStatus`) shows only while it needs a look: none
 * once every member finished its work. A settled, closed group is dimmed.
 * Expands to each member with its lineage depth. The row keeps only launch
 * ids; the live roster supplies progress and descendants.
 */
export function SubagentGroupCard({
  id,
  agents,
}: {
  readonly id: string;
  readonly agents: readonly Pick<SubagentIdentity, "id">[];
}) {
  const { colors } = useTheme();
  const { live, agents: all } = useConversationEnvironment();
  const [expanded, setExpanded] = useDisclosure(`agents:${id}`);
  const rootIsLive = rootLive(live);
  const rows = agentTree(
    all,
    agents.map((agent) => agent.id),
  );
  const members = rows.map((row) => row.agent);
  const totals = agentTotals(members);
  const timing = groupTiming(members, rootIsLive);
  const counts = statusCounts(members, rootIsLive);
  const attention = counts.some((row) => row.status === "waiting_user");
  const settled = !counts.some((row) => isActive(row.status));
  const failed = counts.some((row) => row.status === "failed");
  const summary = statusSummary(members, rootIsLive);
  const status = groupStatus(counts.map((row) => SUBAGENT_STATUS[row.status]));
  const label = `${members.length} ${members.length === 1 ? "subagent" : "subagents"}${members.length > agents.length ? ` (${members.length - agents.length} nested)` : ""}`;
  return (
    <View
      style={[
        styles.card,
        { borderColor: attention ? colors.warn : colors.border, backgroundColor: colors.card },
        settled && !expanded && styles.dimmed,
      ]}
      testID={`agents.${id}`}
    >
      <RowHead
        icon={<ActivityIcon name="layers" />}
        status={status === "done" ? null : { kind: status, label: summary }}
        open={expanded}
        onToggle={() => setExpanded(!expanded)}
        accessibilityLabel={`${label}: ${summary}`}
        style={styles.row}
        testID={`agents.${id}.head`}
      >
        <View style={styles.groupLine}>
          <AvatarStack agents={members} testID={`agents.${id}.avatars`} />
          <View style={styles.text}>
            <View style={styles.titleLine}>
              <AppText variant="footnote" weight="semibold" numberOfLines={1} style={styles.shrink}>
                {label}
              </AppText>
              <AppText variant="caption" tone="muted" mono>
                {`${compactNumber(totals.tools)} tools`}
              </AppText>
            </View>
            <AppText
              variant="caption"
              tone={attention ? "warn" : failed ? "bad" : settled ? "muted" : "info"}
              numberOfLines={1}
            >
              {summary}
            </AppText>
          </View>
        </View>
        <Elapsed start={timing.start} durationMs={timing.duration} active={timing.active} />
      </RowHead>
      {expanded ? (
        <View style={styles.members}>
          {rows.map((row) => (
            <View key={row.agent.id} style={{ marginLeft: row.depth * 14 }}>
              <SubagentCard agent={row.agent} compact />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  compact: { borderRadius: 9 },
  row: { borderRadius: 0 },
  text: { flex: 1, gap: 2, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  shrink: { flexShrink: 1 },
  reportHead: { paddingLeft: LABEL_INSET, minHeight: 32 },
  report: { paddingLeft: LABEL_INSET, paddingRight: SPACE.sm, paddingBottom: SPACE.sm },
  fields: { gap: SPACE.xs },
  field: { gap: 2 },
  members: { gap: SPACE.xs, padding: SPACE.xs },
  dimmed: { opacity: 0.55 },
  groupLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  stack: { flexDirection: "row", alignItems: "center" },
  stacked: { borderWidth: 1.5, borderRadius: AVATAR },
  overlap: { marginLeft: -7 },
  more: { marginLeft: 4 },
});
