import type { TaskSnapshotChange } from "@melonsmasher/noli-contracts";
import {
  snapshotChangeLabel,
  snapshotFieldSides,
  snapshotRepositoryText,
  taskSnapshotStatus,
  type SnapshotDisplay,
} from "@melonsmasher/noli-presentation/timeline";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { MONO } from "../../../ui/typography";
import { ActivityIcon, Caret, DisclosureHead, RowHead } from "../parts";
import { useDisclosure } from "../state/timeline-state";
import { clockTime } from "./format";

function Side({
  label,
  side,
  field,
}: {
  readonly label: "Before" | "After";
  readonly side: SnapshotDisplay;
  readonly field: string;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.side, { borderColor: colors.border }]}
      accessibilityLabel={`${field} ${label.toLowerCase()}`}
    >
      <AppText variant="micro" tone="muted" weight="semibold">
        {label}
      </AppText>
      {side.values?.length ? (
        side.values.map((value, index) => (
          <AppText key={index} variant="caption" selectable style={styles.mono}>
            {`• ${value}`}
          </AppText>
        ))
      ) : side.absence ? (
        <AppText variant="caption" tone="muted" style={styles.absence}>
          {side.absence === "not_set" ? "Not set" : "Empty"}
        </AppText>
      ) : (
        <AppText variant="caption" selectable style={styles.mono}>
          {side.text}
        </AppText>
      )}
    </View>
  );
}

/**
 * An immutable revision diff of a task's issue (desktop TaskSnapshotDiff.svelte):
 * what changed in the tracked fields, lifecycle notices and the revision
 * hashes. Issue text is external context, rendered as escaped text only.
 */
export function TaskSnapshotCard({
  id,
  change,
}: {
  readonly id: string;
  readonly change: TaskSnapshotChange;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useDisclosure(`task-snapshot:${id}`);
  const [revisionOpen, setRevisionOpen] = useDisclosure(`task-revision:${id}`);
  const label = snapshotChangeLabel(change);
  const lifecycle = change.notice.lifecycle;
  return (
    <View style={[styles.card, { borderColor: colors.border }]} testID={`task-snapshot.${id}`}>
      <RowHead
        icon={<ActivityIcon name="tasks" />}
        status={{ kind: taskSnapshotStatus(change), label }}
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={`${label}, ${clockTime(change.observed_ms)}`}
        testID={`task-snapshot.${id}.head`}
      >
        <AppText variant="footnote" tone="text2" style={styles.flex} numberOfLines={2}>
          {label}
        </AppText>
        <AppText variant="micro" tone="muted">
          {clockTime(change.observed_ms)}
        </AppText>
      </RowHead>
      {open ? (
        <View style={styles.body}>
          <AppText variant="caption" tone="muted">
            External issue context. Your instructions are unchanged.
          </AppText>
          {lifecycle.includes("unavailable") ? (
            <AppText variant="footnote">
              The issue was deleted or is no longer visible. This attempt is retained.
            </AppText>
          ) : null}
          {lifecycle.includes("permission_lost") ? (
            <AppText variant="footnote">
              The acting account cannot read this issue. No new content was accepted.
            </AppText>
          ) : null}
          {lifecycle.includes("reopened") ? (
            <AppText variant="footnote">
              The existing attempt continues. Reopening did not start another attempt.
            </AppText>
          ) : null}
          {lifecycle.includes("transferred") ? (
            <View style={styles.section} accessibilityLabel="Issue location changed">
              <AppText variant="caption" weight="semibold">
                Repository
              </AppText>
              <Side
                label="Before"
                field="Repository"
                side={{
                  text: `${snapshotRepositoryText(change.before_issue.repository)}\n${change.before_issue.web_url}`,
                  absence: null,
                }}
              />
              <Side
                label="After"
                field="Repository"
                side={{
                  text: `${snapshotRepositoryText(change.after_issue.repository)}\n${change.after_issue.web_url}`,
                  absence: null,
                }}
              />
            </View>
          ) : null}
          {change.fields.map((field) => {
            const sides = snapshotFieldSides(field);
            return (
              <View
                key={field.field}
                style={styles.section}
                accessibilityLabel={`${sides.label} changed`}
              >
                <AppText variant="caption" weight="semibold">
                  {sides.label}
                </AppText>
                <Side label="Before" side={sides.before} field={sides.label} />
                <Side label="After" side={sides.after} field={sides.label} />
              </View>
            );
          })}
          {change.fields.length === 0 && lifecycle.every((kind) => kind === "changed") ? (
            <AppText variant="footnote">
              Issue revision changed. The tracked fields are unchanged.
            </AppText>
          ) : null}
          <DisclosureHead
            open={revisionOpen}
            onToggle={() => setRevisionOpen(!revisionOpen)}
            accessibilityLabel="Revision"
            style={styles.revisionHead}
          >
            <AppText variant="caption" tone="muted">
              Revision
            </AppText>
            <Caret open={revisionOpen} />
          </DisclosureHead>
          {revisionOpen ? (
            <View style={styles.section}>
              <AppText variant="caption" selectable style={styles.mono}>
                {`Before ${change.before_revision.updated_ms}:${change.before_revision.content_hash}`}
              </AppText>
              <AppText variant="caption" selectable style={styles.mono}>
                {`After ${change.notice.revision.updated_ms}:${change.notice.revision.content_hash}`}
              </AppText>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 9 },
  flex: { flex: 1 },
  body: { gap: SPACE.sm, paddingHorizontal: SPACE.sm, paddingBottom: SPACE.sm },
  section: { gap: SPACE.xxs },
  side: { borderLeftWidth: 2, paddingLeft: SPACE.xs, gap: 2 },
  mono: { fontFamily: MONO.fontFamily },
  absence: { fontStyle: "italic" },
  revisionHead: { paddingHorizontal: 0, alignSelf: "flex-start", minHeight: 28 },
});
