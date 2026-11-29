import type { RunningTool, ToolResultInfo } from "@melonsmasher/noli-contracts";
import {
  readableOutput,
  toolSections,
  type ActivityLine,
} from "@melonsmasher/noli-presentation/timeline";
import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { TaskGlyph, type IconName } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { CodeBlock } from "../code/CodeBlock";
import { Markdown } from "../markdown/Markdown";
import {
  ActivityIcon,
  Caret,
  DisclosureHead,
  LABEL_INSET,
  RowHead,
  SectionTitle,
  type RowStatus,
} from "../parts";
import { useDisclosure } from "../state/timeline-state";
import { toolArgSummary } from "./format";
import { ShimmerText } from "./LiveRows";

export interface ToolCallCardProps {
  /** Disclosure id; raw details use `raw:${id}`. */
  readonly id: string;
  readonly name: string;
  /**
   * The row's one label (`workEntryLabel`): T3's factual label, the command
   * text, `Read path` or the search, or the live row's present tense.
   */
  readonly label: string;
  /** The row's status (activityLine), shared with find and copy. */
  readonly line: ActivityLine;
  /**
   * The agent's stated intent in its status's tense ("Reproduced the flake").
   * Rows are strict T3 labels, so it heads the open body.
   */
  readonly intent?: string | null;
  readonly icon: IconName;
  readonly args: unknown;
  readonly result?: ToolResultInfo | null;
  readonly running?: RunningTool | null;
  /** What kind of operation this is (Edits, Skills, Shell command), for screen readers. */
  readonly kind?: string | null;
  /** The active turn's one live row: the label shimmers. */
  readonly live?: boolean;
  /** An edit: stream its proposed per-file diff while it runs. */
  readonly livePreview?: boolean;
  /** Keep a just-finished edit's preview open (the 3 s grace period). */
  readonly keepPreviewOpen?: boolean;
}

/**
 * A work-log row shows a status only when it needs a look (spec 3.4): running,
 * waiting, failed, stopped or unknown. A done row shows nothing.
 */
export function attention(line: Pick<ActivityLine, "status" | "label">): RowStatus | null {
  return line.status && line.status !== "done" ? { kind: line.status, label: line.label } : null;
}

type TodoLine = { done: boolean; active: boolean; text: string };

/** A `todo` tool's markdown checklist output as task lines, in its own order. */
export function todoLines(output: string): TodoLine[] {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*-\s*\[([ xX])\]\s*(.+)$/.exec(line);
    if (!match) return [];
    const text = match[2]!;
    return [
      {
        done: match[1]!.toLowerCase() === "x",
        active: /\(in progress\)\s*$/.test(text),
        text: text.replace(/\s*\(in progress\)\s*$/, ""),
      },
    ];
  });
}

/**
 * One tool call as T3's work-log row (`TimelineWorkEntryRow`, desktop
 * ToolCallCard.svelte): its action's icon, its one label and an attention
 * status (no done mark), opening to the agent's intent, the argument
 * summary, its sections as code, its output and raw details. A running edit
 * streams its proposed per-file diffs from the server's preview
 * (`perFileDiffPreview`/`previewDiff`; never partial JSON), with "Receiving
 * the proposed edit. It isn't applied yet."
 */
export const ToolCallCard = memo(function ToolCallCard({
  id,
  name,
  label,
  line,
  intent = null,
  icon,
  args,
  result = null,
  running = null,
  kind = null,
  live = false,
  livePreview = false,
  keepPreviewOpen = false,
}: ToolCallCardProps) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useDisclosure(id);
  const [rawOpen, setRawOpen] = useDisclosure(`raw:${id}`);
  const summary = toolArgSummary(name, args);
  const interrupted = result?.interruption ?? null;
  const isError = !!result?.is_error && !interrupted;
  const isRunning = !result && running !== null;
  const previewing = livePreview && isRunning;
  const shown = previewing || keepPreviewOpen || expanded;
  const sections = useMemo(() => (shown ? toolSections(name, args) : []), [shown, name, args]);
  // The mono argument summary left the row (spec 3.4): it heads the body unless the label or a section says it.
  const argsLine =
    summary && summary !== label && !sections.some((section) => section.text.includes(summary))
      ? summary
      : null;
  const outputInDetails =
    !isError &&
    !interrupted &&
    (livePreview || /(?:^|[.:/])(?:edit|apply_patch)$/.test(name)) &&
    sections.some((section) => section.diff);
  // Collapsed cards never read the (possibly growing) output.
  const output =
    shown && !outputInDetails ? readableOutput(result?.text ?? running?.output ?? "") : "";
  const tasks = /(?:^|[.:/])todo$/.test(name) ? todoLines(output) : [];

  return (
    <View style={styles.tool}>
      <RowHead
        icon={<ActivityIcon name={icon} />}
        status={attention(line)}
        open={shown}
        onToggle={() => {
          if (!previewing) setExpanded(!expanded);
        }}
        accessibilityLabel={`${kind ? `${kind}. ` : ""}${label}${summary && summary !== label ? `: ${summary}` : ""}`}
        testID={`tool.${id}`}
      >
        {live ? (
          <ShimmerText>{label}</ShimmerText>
        ) : (
          <AppText variant="footnote" tone="muted" numberOfLines={1} style={styles.label}>
            {label}
          </AppText>
        )}
      </RowHead>
      {shown ? (
        <View style={[styles.body, { borderColor: colors.border }]} testID={`tool.${id}.body`}>
          {intent && intent !== label ? (
            <AppText variant="footnote" tone="text2" testID={`tool.${id}.intent`}>
              {intent}
            </AppText>
          ) : null}
          {previewing ? (
            <AppText
              variant="micro"
              tone="muted"
              mono
              accessibilityRole="text"
              accessibilityLiveRegion="polite"
            >
              {"Receiving the proposed edit. It isn't applied yet."}
            </AppText>
          ) : null}
          {argsLine ? (
            <AppText variant="caption" tone="muted" mono selectable>
              {argsLine}
            </AppText>
          ) : null}
          {sections.map((section, index) => (
            <View key={index}>
              <SectionTitle>{section.title}</SectionTitle>
              <CodeBlock
                text={section.text}
                language={section.language}
                diff={section.diff}
                settled={!previewing}
              />
            </View>
          ))}
          {output ? (
            <View style={isError ? [styles.errorOutput, { borderLeftColor: colors.bad }] : null}>
              <SectionTitle>
                {interrupted ? "Stopped" : isError ? "Error" : isRunning ? "Live output" : "Output"}
              </SectionTitle>
              {tasks.length ? (
                <View style={styles.tasks} accessibilityRole="list">
                  {tasks.map((task, index) => (
                    <View key={index} style={styles.task}>
                      <TaskGlyph
                        status={task.done ? "completed" : task.active ? "in_progress" : "pending"}
                        label={task.done ? "Completed" : task.active ? "In progress" : "To do"}
                      />
                      <AppText
                        variant="footnote"
                        tone={task.active ? "text" : "text2"}
                        style={styles.taskText}
                      >
                        {task.text}
                      </AppText>
                    </View>
                  ))}
                </View>
              ) : livePreview || /bash|shell|exec|read|grep|glob|edit|write/.test(name) ? (
                <CodeBlock text={output} diff={livePreview} settled={!isRunning} />
              ) : (
                <Markdown source={output} settled={!isRunning} variant="footnote" />
              )}
            </View>
          ) : !output && isRunning && !sections.length ? (
            <AppText variant="footnote" tone="muted">
              {previewing ? "Receiving the edit…" : "Waiting for output…"}
            </AppText>
          ) : !output && result && !sections.length ? (
            <AppText variant="footnote" tone="muted">
              {interrupted
                ? interrupted === "not_started"
                  ? "Stopped before the tool started."
                  : "Stopped when queued work took over."
                : "Finished with no output."}
            </AppText>
          ) : null}
          <DisclosureHead
            open={rawOpen}
            onToggle={() => setRawOpen(!rawOpen)}
            accessibilityLabel="Raw details"
            style={styles.raw}
          >
            <AppText variant="caption" tone="muted">
              Raw details
            </AppText>
            <Caret open={rawOpen} />
          </DisclosureHead>
          {rawOpen ? (
            <View style={styles.rawBody}>
              <SectionTitle>{`${name} · arguments`}</SectionTitle>
              <CodeBlock text={JSON.stringify(args ?? {}, null, 2)} language="json" />
              {result?.text || running?.output ? (
                <>
                  <SectionTitle>{result ? "Original result" : "Live output"}</SectionTitle>
                  <CodeBlock text={result?.text ?? running?.output ?? ""} settled={!!result} />
                </>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  tool: { minWidth: 0 },
  label: { flex: 1, minWidth: 0 },
  // Today's detail panel (sections, code, Raw details), indented to the label column.
  body: {
    gap: SPACE.sm,
    marginLeft: LABEL_INSET,
    marginTop: 2,
    marginBottom: SPACE.xs,
    padding: SPACE.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 9,
  },
  errorOutput: { borderLeftWidth: 2, paddingLeft: SPACE.sm },
  tasks: { gap: SPACE.sm },
  task: { flexDirection: "row", alignItems: "center", gap: 9 },
  taskText: { flex: 1 },
  raw: { minHeight: 28, paddingHorizontal: 0, alignSelf: "flex-start" },
  rawBody: { gap: SPACE.xs },
});
