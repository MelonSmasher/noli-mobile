import {
  foldCause,
  foldLabel,
  rowGap,
  type TimelineRow,
  type TurnFiles as TurnFilesData,
} from "@melonsmasher/noli-presentation/timeline";
import { memo } from "react";
import { StyleSheet, View } from "react-native";

import { NoliIcon } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { useConversationEnvironment } from "../conversation-context";
import { FOLD_HEIGHT, type FeedEntry } from "../feed/projector";
import { Caret } from "../parts";
import { RowProvider } from "../state/timeline-state";
import { ActivityDrawer } from "./ActivityDrawer";
import { ThinkingRow, WorkingHeader } from "./LiveRows";
import { SubagentCard, SubagentGroupCard } from "./SubagentCards";
import { TimelineItemView } from "./TimelineItemView";
import { AgentExchange, StreamDraftView } from "./TurnRows";

function SubagentsRow({ row }: { readonly row: Extract<TimelineRow, { kind: "subagents" }> }) {
  const { agents } = useConversationEnvironment();
  // Several launches, or a launch whose descendants belong in its card, take the group card.
  const group =
    row.agents.length > 1 ||
    (!row.notification &&
      agents.some((agent) => row.agents.some((parent) => parent.id === agent.parent_id)));
  return group ? (
    <SubagentGroupCard id={row.id} agents={row.agents} />
  ) : (
    <SubagentCard
      agent={row.agents[0]!}
      {...(row.notification ? { notification: row.notification } : {})}
    />
  );
}

function RowContent({
  entry,
  files,
  terminal,
}: {
  readonly entry: Extract<FeedEntry, { kind: "row" }>;
  readonly files?: TurnFilesData;
  readonly terminal: boolean;
}) {
  const row = entry.row;
  switch (row.kind) {
    case "subagents":
      return <SubagentsRow row={row} />;
    case "worklog":
      return <ActivityDrawer row={row} live={entry.live} />;
    case "exchange":
      return <AgentExchange exchange={row} />;
    case "draft":
      return <StreamDraftView draft={row.draft} />;
    case "message":
      return (
        <TimelineItemView
          item={row.item}
          {...(row.annotation ? { annotation: row.annotation } : {})}
          {...(files ? { changedFiles: files } : {})}
          terminal={terminal}
        />
      );
  }
}

/**
 * A turn's folded work (T3 mobile `ThreadFeed` run fold): a 42 px row over a
 * bottom rule, `Worked for 3m 12s` at the body size, muted with tabular
 * digits, and a chevron turning 90° in 180 ms; a superseded attempt adds its
 * cause. When the turn recorded edits, a trailing `+a −d ›` (T3
 * `TurnDiffStat`) opens its changed files.
 */
function FoldRow({
  entry,
  onToggle,
  onOpenFiles,
}: {
  readonly entry: Extract<FeedEntry, { kind: "fold" }>;
  readonly onToggle: (foldId: string) => void;
  readonly onOpenFiles?: (rowId: string) => void;
}) {
  const { colors } = useTheme();
  const label = foldLabel(entry.fold);
  const cause = foldCause(entry.fold);
  const files = entry.files;
  return (
    <View style={styles.fold}>
      <View style={[styles.foldRow, { borderBottomColor: colors.separator }]}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={cause ? `${label}. ${cause}` : label}
          accessibilityState={{ expanded: entry.open }}
          onPress={() => onToggle(entry.fold.id)}
          hitSlop={4}
          style={styles.foldToggle}
          testID={`fold.${entry.fold.id}`}
        >
          <AppText variant="footnote" tone="muted" numberOfLines={1} style={styles.foldLabel}>
            {label}
          </AppText>
          {cause ? (
            <AppText variant="micro" tone="muted" numberOfLines={1} style={styles.shrink}>
              {cause}
            </AppText>
          ) : null}
          <Caret open={entry.open} size={15} />
        </Touchable>
        {files && onOpenFiles ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`Review ${files.count} ${files.count === 1 ? "file" : "files"} changed, ${files.additions} additions, ${files.removals} deletions`}
            onPress={() => onOpenFiles(files.rowId)}
            hitSlop={4}
            style={styles.stat}
            testID={`fold.${entry.fold.id}.files`}
          >
            <AppText variant="caption" weight="medium" tone="ok" style={styles.tabular}>
              {`+${files.additions}`}
            </AppText>
            <AppText variant="caption" weight="medium" tone="bad" style={styles.tabular}>
              {`−${files.removals}`}
            </AppText>
            <View style={styles.forward} aria-hidden>
              <NoliIcon name="chevron" size={12} color={colors.muted} />
            </View>
          </Touchable>
        ) : null}
      </View>
    </View>
  );
}

/**
 * One feed entry with its row gap. Memoized on the entry object, which the
 * projector keeps identical for unchanged rows: settled history does not
 * re-render while a reply streams.
 */
export const FeedRow = memo(function FeedRow({
  entry,
  files,
  terminal = false,
  onToggleFold,
  onOpenFiles,
}: {
  readonly entry: FeedEntry;
  readonly files?: TurnFilesData;
  /** The row is a finished turn's final answer (`TurnPresentation.terminal`). */
  readonly terminal?: boolean;
  readonly onToggleFold: (foldId: string) => void;
  /** Shows a folded turn's changed files (the card under its answer row). */
  readonly onOpenFiles?: (rowId: string) => void;
}) {
  switch (entry.kind) {
    case "fold":
      return (
        <FoldRow entry={entry} onToggle={onToggleFold} {...(onOpenFiles ? { onOpenFiles } : {})} />
      );
    case "working":
      return <WorkingHeader startedMs={entry.startedMs} compacting={entry.compacting} />;
    case "thinking":
      return (
        <View style={styles.thinking}>
          <ThinkingRow thought={entry.thought} />
        </View>
      );
    case "row":
      return (
        <RowProvider rowId={entry.id}>
          <View style={{ paddingBottom: rowGap(entry.row) }} testID={`row.${entry.id}`}>
            <RowContent entry={entry} terminal={terminal} {...(files ? { files } : {})} />
          </View>
        </RowProvider>
      );
  }
});

const styles = StyleSheet.create({
  // T3's `mb-1` under the rule is inside the fold's fixed 42 px.
  fold: { height: FOLD_HEIGHT, paddingBottom: 4 },
  foldRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 2,
  },
  foldToggle: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
  },
  foldLabel: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  shrink: { flexShrink: 1 },
  stat: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingLeft: SPACE.xs,
  },
  tabular: { fontVariant: ["tabular-nums"] },
  forward: { transform: [{ rotate: "-90deg" }] },
  thinking: { paddingBottom: 8 },
});
