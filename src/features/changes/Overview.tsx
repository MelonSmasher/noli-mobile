import type { ChangeRequest, FileChange } from "@melonsmasher/noli-contracts";
import { StyleSheet, Text, View } from "react-native";

import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ContextMenu, type ContextMenuItem } from "../../ui/ContextMenu";
import { ListRowLayout } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { StaleLabel } from "../../ui/StaleLabel";
import { useTheme } from "../../ui/theme";
import { CODE_SURFACE, MONO } from "../../ui/typography";
import type { ActionState } from "./actions";
import { reviewKey, reviewReference, totals, type Gate } from "./model";
import { reviewStatus, RowStatus } from "./status";

export interface Gates {
  readonly commit: Gate;
  readonly push: Gate;
  readonly review: Gate;
}

type ReviewMenuId = "open" | "checks" | "web" | "refresh" | "unlink";

export interface OverviewProps {
  readonly machine: string;
  readonly online: boolean;
  /** When the copy on screen was saved, while it is the device's copy. */
  readonly savedMs: number | null;
  readonly files: readonly FileChange[] | null;
  /** Git actions are offered at all: a Git workspace on a thread that is not archived. */
  readonly git: boolean;
  readonly gates: Gates;
  readonly action: ActionState | null;
  readonly changes: readonly ChangeRequest[];
  /** "Commit again" after a commit the server refused because the changes moved. */
  readonly onCommit: () => void;
  readonly onCheck: () => void;
  /** Opens a review: in Tasks when `inTasks` says so, otherwise its web page. */
  readonly onOpenReview: (change: ChangeRequest) => void;
  /** Opens a review's CI in Tasks (offered only when `inTasks`). */
  readonly onOpenChecks: (change: ChangeRequest) => void;
  readonly onOpenWeb: (change: ChangeRequest) => void;
  /** Whether a review opens in Tasks: its repository is a Tasks project on this machine. */
  readonly inTasks: (change: ChangeRequest) => boolean;
  /** The review (`reviewKey`) being resolved to open in Tasks, if any. */
  readonly opening: string | null;
  readonly onRefreshReviews: () => void;
  readonly onUnlink: (change: ChangeRequest) => void;
}

/**
 * Above the diff: where the copy came from, the totals, the latest Git
 * action and the thread's linked reviews. Commit, Push and Create review are
 * the header's Git menu (T3's review header), which says why
 * any is unavailable.
 */
export function Overview(props: OverviewProps) {
  const { colors } = useTheme();
  const { files, gates, action } = props;
  const sum = files ? totals(files) : null;
  return (
    <View style={styles.overview} testID="changes.overview">
      {!props.online ? (
        <Notice
          tone="warn"
          title={`${props.machine} is offline`}
          detail="Showing the last copy on this phone. Commit, push and reviews need the machine online; nothing is queued."
          testID="changes.offline"
        />
      ) : null}
      <View style={styles.summary}>
        {files && sum ? (
          <Text style={[styles.mono, { color: colors.text }]} testID="changes.totals">
            {`${files.length} ${files.length === 1 ? "file" : "files"} `}
            <Text style={{ color: colors.okText }}>+{sum.additions}</Text>{" "}
            <Text style={{ color: colors.badText }}>−{sum.deletions}</Text>
          </Text>
        ) : null}
        {props.savedMs !== null ? <StaleLabel at={props.savedMs} testID="changes.saved" /> : null}
      </View>
      {action ? (
        <Card>
          <ListRowLayout
            label={action.label}
            {...(action.detail ? { description: action.detail } : {})}
            accessory={
              <RowStatus kind={action.status} label={action.label} testID="changes.action.status" />
            }
          />
          {action.next === "commitAgain" ? (
            <View style={styles.actionButtons}>
              <Button
                label="Commit again"
                onPress={props.onCommit}
                disabled={!!gates.commit}
                testID="changes.commitAgain"
              />
            </View>
          ) : action.next === "check" ? (
            <View style={styles.actionButtons}>
              <Button
                label="Check outcome"
                tone="neutral"
                onPress={props.onCheck}
                disabled={!props.online}
                testID="changes.check"
              />
            </View>
          ) : null}
        </Card>
      ) : null}
      {props.changes.length ? (
        <ListSection title="Linked reviews" testID="changes.reviews">
          {props.changes.map((change) => {
            const key = reviewKey(change);
            const status = reviewStatus(change);
            const reference = reviewReference(change);
            const writable = props.online && props.git;
            const inTasks = props.inTasks(change);
            // Resolving the review needs the machine; one open at a time.
            const openable = props.online && props.opening === null;
            const items: ContextMenuItem<ReviewMenuId>[] = inTasks
              ? [
                  { id: "open", title: `Open ${reference}`, disabled: !openable },
                  { id: "checks", title: `CI for ${reference}`, disabled: !openable },
                  { id: "web", title: "Open in browser" },
                ]
              : [{ id: "open", title: `Open ${reference}` }];
            items.push(
              { id: "refresh", title: "Refresh", disabled: !writable },
              { id: "unlink", title: "Unlink from thread", destructive: true, disabled: !writable },
            );
            const shown =
              props.opening === key
                ? { kind: "running" as const, label: `Opening ${reference}` }
                : status;
            return (
              <ContextMenu
                key={key}
                trigger="press"
                title={`${reference} · ${change.title}`}
                items={items}
                onSelect={(id) => {
                  switch (id) {
                    case "open":
                      return props.onOpenReview(change);
                    case "checks":
                      return props.onOpenChecks(change);
                    case "web":
                      return props.onOpenWeb(change);
                    case "refresh":
                      return props.onRefreshReviews();
                    case "unlink":
                      return props.onUnlink(change);
                  }
                }}
                testID={`changes.review.${change.number}`}
              >
                <ListRowLayout
                  label={`${reference} ${change.title}`}
                  description={`${change.draft ? "Draft · " : ""}${change.head_branch} → ${change.base_branch} · ${change.repository}`}
                  accessory={<RowStatus kind={shown.kind} label={shown.label} />}
                />
              </ContextMenu>
            );
          })}
        </ListSection>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overview: {
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.md,
  },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: SPACE.sm,
  },
  mono: { fontFamily: MONO.fontFamily, fontSize: CODE_SURFACE.fontSize },
  actionButtons: { flexDirection: "row", paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm },
});
