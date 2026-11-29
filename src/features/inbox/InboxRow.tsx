import type { ChangeRequest } from "@melonsmasher/noli-contracts";
import { memo } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { BrailleSpinner, NoliIcon, ThreadStatusGlyph } from "../../brand";
import { AppText } from "../../ui/AppText";
import { ContextMenu } from "../../ui/ContextMenu";
import { Icon } from "../../ui/Icon";
import { SPACE } from "../../ui/metrics";
import { MonoMeta } from "../../ui/MonoMeta";
import { SwipeableRow } from "../../ui/SwipeableRow";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import type { InboxRow as Row } from "./model/inbox";
import { pendingFinishLabel, rowMenu, rowSwipes, type RowActionId } from "./model/row-actions";
import { agentSummary, type LineStatus } from "./model/status";
import { ProjectIcon } from "../projects/ProjectIcon";

/** T3's row variants: "card" (three lines) for Active, "slim" (one line) for Snoozed and Settled. */
export type RowVariant = "card" | "slim";

export interface InboxRowProps {
  readonly row: Row;
  /** Line 1's one status, precomputed per minute so rows compare by value. */
  readonly status: LineStatus;
  readonly variant: RowVariant;
  /** A hairline under the row, inset to its text (iOS only, as T3). */
  readonly divider: boolean;
  /** Line 3 names the machine (more than one is paired). */
  readonly showMachine: boolean;
  readonly onOpen: (row: Row) => void;
  readonly onAction: (row: Row, action: RowActionId) => void;
}

const CHECKS_GLYPH = { passing: "✓", failing: "✗", pending: "…" } as const;

/**
 * T3's row geometry (thread-list-v2-row-appearance): iOS rows sit on the
 * screen at 1.25 rem gutters with an inset hairline between them; Android
 * rows are rounded 20 dp tiles 8 dp in from the edges, without dividers.
 */
const GUTTER = Platform.OS === "android" ? SPACE.sm : SPACE.md + SPACE.xxs;
const DIVIDERS = Platform.OS === "ios";

/** `!12 ✓`, `#7 merged`: the newest linked review with its checks. */
export function changeLabel(changes: readonly ChangeRequest[]): string | null {
  const change = changes.find((candidate) => candidate.state === "open") ?? changes[0];
  if (!change) return null;
  const number = `${change.forge === "gitlab" ? "!" : "#"}${change.number}`;
  if (change.state !== "open") return `${number} ${change.state}`;
  return change.checks ? `${number} ${CHECKS_GLYPH[change.checks]}` : number;
}

/**
 * A Home row (T3 `ThreadListV2Row`, thread-list-v2-items 474-1308; Noli
 * status and brand glyphs). The card variant:
 * 1. project badge and name, a draft mark, and one status (or the time);
 * 2. the title over two lines, heavier while unread;
 * 3. mono branch · machine · review · agents, with the thread's status glyph
 *    where T3 shows its provider.
 * The slim variant (Snoozed, Settled) is one line: a dimmed badge, the title
 * and the status or time in mono. Swipes and the long-press menu act on
 * both; an offline machine's row is read-only, its state a glyph on line 1.
 */
export const InboxRow = memo(function InboxRow({
  row,
  status,
  variant,
  divider,
  showMachine,
  onOpen,
  onAction,
}: InboxRowProps) {
  const { colors } = useTheme();
  const { thread } = row;
  const swipes = rowSwipes(row);
  const menu = rowMenu(row);
  const finish = pendingFinishLabel(thread);
  const title = thread.title || "Untitled";
  const label = [
    title,
    `${row.projectName} on ${row.machineLabel}`,
    // The machine's state is a glyph on screen; spoken as "workstation, reconnecting".
    status.kind === "offline" || status.kind === "connecting"
      ? `${row.machineLabel}, ${status.label.toLowerCase()}`
      : status.label,
    row.hasDraft ? "draft" : null,
    thread.needs_attention ? (thread.attention_reason ?? "needs attention") : null,
    thread.pending_thread_open ? "proposes a new thread" : null,
    finish,
  ]
    .filter((part, index, parts) => part && parts.indexOf(part) === index)
    .join(", ");
  const project = (
    <ProjectIcon
      machineId={row.machineId}
      project={row.project}
      fallbackId={thread.project_id ?? null}
      size="inline"
      testID={`inbox.row.${row.key}.project`}
    />
  );
  const draft = row.hasDraft ? (
    <View accessible={false} testID="inbox.row.draft">
      <NoliIcon name="pencil" size={12} color={colors.muted} />
    </View>
  ) : null;
  const content =
    variant === "card" ? (
      <View style={styles.card}>
        <View style={styles.line}>
          {project}
          <AppText
            variant="footnote"
            tone="muted"
            weight="medium"
            numberOfLines={1}
            style={styles.grow}
          >
            {row.projectName}
          </AppText>
          {draft}
          <StatusText status={status} />
        </View>
        <AppText variant="body" weight={thread.unread ? "heavy" : "semibold"} numberOfLines={2}>
          {title}
        </AppText>
        <View style={styles.line}>
          <View style={styles.grow}>
            <MonoMeta
              parts={[
                thread.workspace.branch
                  ? `${thread.workspace.kind === "worktree" ? "⎇ " : ""}${thread.workspace.branch}`
                  : null,
                showMachine ? row.machineLabel : null,
                changeLabel(thread.changes),
                agentSummary(thread),
              ]}
            />
          </View>
          {/* While the machine isn't connected, line 1 shows that once, and the
              thread's last known activity isn't shown as current. */}
          {row.online ? (
            <ThreadStatusGlyph
              activity={thread.activity}
              unread={thread.unread}
              attention={thread.needs_attention}
              settled={thread.settlement.settled}
              activeAgentCount={thread.active_agent_count ?? 0}
            />
          ) : null}
        </View>
      </View>
    ) : (
      <View style={styles.slim}>
        <View style={styles.dim}>{project}</View>
        <AppText tone="text2" numberOfLines={1} style={styles.grow}>
          {title}
        </AppText>
        {draft}
        <StatusText status={status} mono />
      </View>
    );
  const body = (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens the thread. Long press for actions."
      accessibilityActions={menu
        .filter((item) => !item.disabled)
        .map((item) => ({ name: item.id, label: item.title }))}
      onAccessibilityAction={(event) => {
        const item = menu.find((candidate) => candidate.id === event.nativeEvent.actionName);
        if (item && !item.disabled) onAction(row, item.id);
      }}
      onPress={() => onOpen(row)}
      style={[
        styles.row,
        { backgroundColor: colors.screen },
        Platform.OS === "android" && styles.tile,
        row.pending && styles.pending,
      ]}
      testID={`inbox.row.${row.key}`}
    >
      {content}
      {DIVIDERS && divider ? (
        <View style={[styles.divider, { backgroundColor: colors.separator }]} />
      ) : null}
    </Touchable>
  );
  return (
    <SwipeableRow
      actions={swipes.map((swipe) => ({
        ...swipe,
        onPress: () => onAction(row, swipe.id),
      }))}
      testID={`inbox.swipe.${row.key}`}
    >
      <ContextMenu
        trigger="longPress"
        title={`${title} · ${row.machineLabel}`}
        items={menu}
        onSelect={(id) => onAction(row, id)}
      >
        {body}
      </ContextMenu>
    </SwipeableRow>
  );
});

/**
 * Line 1's one status: T3's coloured label, with Noli's braille spinner while
 * working; a machine that isn't connected is a glyph alone (the spinner while
 * it reconnects, cloud-off while offline).
 */
function StatusText({
  status,
  mono = false,
}: {
  readonly status: LineStatus;
  readonly mono?: boolean;
}) {
  const { colors } = useTheme();
  switch (status.kind) {
    case "working":
      return (
        <View style={styles.status}>
          <BrailleSpinner size="sm" color={colors.accent} />
          <AppText variant="caption" weight="bold" tone="accent">
            {status.label}
          </AppText>
        </View>
      );
    case "needsInput":
    case "attention":
    case "finish":
      return (
        <AppText variant="caption" weight="bold" tone="warn" numberOfLines={1}>
          {status.label}
        </AppText>
      );
    case "proposal":
      return (
        <AppText variant="caption" weight="bold" tone="accent" numberOfLines={1}>
          {status.label}
        </AppText>
      );
    case "failed":
      return (
        <AppText variant="caption" weight="bold" tone="bad">
          {status.label}
        </AppText>
      );
    // The machine's state, shown not told: the row's label says it.
    case "offline":
      return (
        <View accessible={false} style={styles.status} testID="inbox.row.offline">
          <NoliIcon name="cloud-off" size={12} color={colors.muted} />
        </View>
      );
    case "connecting":
      return (
        <View accessible={false} style={styles.status} testID="inbox.row.connecting">
          <BrailleSpinner size="sm" color={colors.muted} />
        </View>
      );
    case "waiting":
      return (
        <View style={styles.status}>
          <Icon name="clock" color={colors.muted} size={12} />
          <AppText variant="caption" tone="muted">
            {status.label}
          </AppText>
        </View>
      );
    case "settling":
    case "time":
      return (
        <AppText variant={mono ? "footnote" : "caption"} tone="muted" mono={mono}>
          {status.label}
        </AppText>
      );
  }
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: GUTTER },
  // T3 thread-list-v2-row-appearance.android.ts 12-17: 8 dp in, 2 dp apart.
  tile: { marginHorizontal: 8, marginVertical: 2, borderRadius: 20, overflow: "hidden" },
  card: { paddingVertical: SPACE.sm, gap: SPACE.xxs },
  slim: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingVertical: SPACE.xs,
  },
  dim: { opacity: 0.4 },
  pending: { opacity: 0.55 },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, minWidth: 0 },
  grow: { flex: 1, minWidth: 0 },
  status: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs },
  divider: { height: StyleSheet.hairlineWidth, marginRight: -GUTTER },
});
