import {
  turnFileTotals,
  type TurnFile,
  type TurnFiles as TurnFilesData,
} from "@melonsmasher/noli-presentation/timeline";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { CodeBlock } from "../code/CodeBlock";
import { Caret, DisclosureHead } from "../parts";
import { useDisclosure } from "../state/timeline-state";

/** `+a −d` in the diff colours (T3 `DiffStatLabel`). */
function DiffStat({
  additions,
  removals,
  variant = "caption",
}: {
  readonly additions: number;
  readonly removals: number;
  readonly variant?: "caption" | "footnote";
}) {
  return (
    <View style={styles.stat} aria-hidden>
      <AppText variant={variant} tone="ok" mono>
        {`+${additions}`}
      </AppText>
      <AppText variant={variant} tone="bad" mono>
        {`−${removals}`}
      </AppText>
    </View>
  );
}

function TurnFileRow({ id, file }: { readonly id: string; readonly file: TurnFile }) {
  const [open, setOpen] = useDisclosure(`turn-file:${id}:${file.path}`);
  return (
    <View>
      <DisclosureHead
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={`${file.path}, ${file.additions} added, ${file.removals} removed`}
        style={styles.file}
      >
        <AppText variant="caption" mono numberOfLines={1} style={styles.path}>
          {file.path}
        </AppText>
        <DiffStat additions={file.additions} removals={file.removals} />
        <Caret open={open} />
      </DisclosureHead>
      {open ? <CodeBlock text={file.diff} diff chrome={false} /> : null}
    </View>
  );
}

/**
 * The files a turn's recorded edits changed, as a card under its final
 * answer (T3 `ChangedFilesTree` card, desktop TurnFiles.svelte): "2 changed
 * files +3 −2", then each file with its patch. A partial record of
 * successful edits, not the workspace diff (that is Changes).
 */
export function TurnFiles({ id, files }: { readonly id: string; readonly files: TurnFilesData }) {
  const { colors } = useTheme();
  const count = files.files.length;
  const totals = turnFileTotals(files.files);
  const title = count ? `${count} changed ${count === 1 ? "file" : "files"}` : "Turn changes";
  return (
    <View
      style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
      testID={`turn-files.${id}`}
    >
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={`${title}, ${totals.additions} added, ${totals.removals} removed. Recorded from this turn's edits`}
        style={[styles.head, { borderBottomColor: colors.border }]}
      >
        <AppText variant="footnote" weight="semibold" tone="text2">
          {title}
        </AppText>
        {count ? (
          <DiffStat additions={totals.additions} removals={totals.removals} variant="footnote" />
        ) : null}
      </View>
      {files.files.map((file) => (
        <TurnFileRow key={file.path} id={id} file={file} />
      ))}
      {files.limited ? (
        <AppText variant="caption" tone="muted" style={styles.limited}>
          Turn edit preview limit reached. This is a partial record, not the workspace diff.
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: SPACE.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  stat: { flexDirection: "row", gap: 6 },
  file: { paddingHorizontal: SPACE.sm },
  path: { flex: 1 },
  limited: { paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs },
});
