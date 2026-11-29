import type { SubagentInfo } from "@melonsmasher/noli-contracts";
import {
  agentDetail,
  agentStartMs,
  agentStatus,
  agentTitle,
  isActive,
  statusLabel,
  type AgentStatus,
} from "@melonsmasher/noli-presentation/timeline";
import { StyleSheet, View } from "react-native";

import { NoliIcon, SubagentAvatar } from "../../brand";
import { AppText, type TextTone } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { Elapsed } from "../conversation/rows/SubagentCards";

/** Indent per lineage level, with the guide line beside it (desktop AgentHub `--depth`). */
const INDENT = 14;

const KIND_LABEL: Readonly<Record<string, string>> = {
  advisor: "advisor",
  main: "main session",
  unknown: "kind unknown",
};

/** The status word's colour after the title (T3 `SUBAGENT_TONE_TEXT_CLASS`). */
const STATUS_TONE: Readonly<Record<AgentStatus, TextTone>> = {
  working: "accent",
  waiting_user: "warn",
  waiting_work: "warn",
  queued: "warn",
  done: "ok",
  failed: "bad",
  stopped: "muted",
  unknown: "muted",
};

export interface AgentRowProps {
  readonly agent: SubagentInfo;
  readonly depth: number;
  /** Whether the root process is live; a stopped root stops its children's spinners. */
  readonly rootLive: boolean;
  readonly onOpen: (agent: SubagentInfo) => void;
}

/**
 * One roster row, laid out as T3's `SubagentRow`: the identity avatar, then
 * "title · status" in the status's colour with the elapsed time and a
 * chevron, a metadata line (agent type and model), and its live intent or
 * report in up to three lines. Descendants sit under their parent, indented
 * (desktop AgentHub). The whole row opens the child's conversation.
 */
export function AgentRow({ agent, depth, rootLive, onOpen }: AgentRowProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const status = agentStatus(agent, rootLive);
  const title = agentTitle(agent);
  const detail = agentDetail(agent, null, rootLive);
  const type = [
    agent.agent && agent.agent !== title ? agent.agent : null,
    KIND_LABEL[agent.kind ?? "unknown"],
  ]
    .filter(Boolean)
    .join(" · ");
  const metadata = [type, agent.model].filter(Boolean).join(" · ");
  const kind =
    agent.kind === "main" || agent.kind === "sub" || agent.kind === "advisor"
      ? agent.kind
      : "unknown";
  return (
    <View style={[styles.wrap, { paddingLeft: SPACE.md + depth * INDENT }]}>
      {depth > 0 ? (
        <View
          style={[styles.guide, { left: SPACE.md + depth * INDENT - INDENT / 2 }]}
          aria-hidden
        />
      ) : null}
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${statusLabel(status)}${metadata ? `, ${metadata}` : ""}${depth ? `, nested ${depth} below` : ""}`}
        accessibilityHint={
          detail ? `${detail}. Opens its conversation.` : "Opens its conversation."
        }
        onPress={() => onOpen(agent)}
        style={styles.row}
        testID={`roster.${agent.id}`}
      >
        <SubagentAvatar name={agent.agent} id={agent.id} kind={kind} size={28} />
        <View style={styles.text}>
          <View style={styles.titleLine}>
            <AppText variant="footnote" weight="semibold" numberOfLines={1} style={styles.shrink}>
              {title}
            </AppText>
            <AppText variant="caption" tone="muted" aria-hidden>
              ·
            </AppText>
            <AppText
              variant="caption"
              weight="semibold"
              tone={STATUS_TONE[status]}
              numberOfLines={1}
              testID={`roster.${agent.id}.status`}
            >
              {statusLabel(status)}
            </AppText>
          </View>
          {metadata ? (
            <AppText variant="caption" tone="muted" numberOfLines={1}>
              {metadata}
            </AppText>
          ) : null}
          {detail ? (
            <AppText
              variant="caption"
              tone={status === "failed" ? "bad" : "text2"}
              numberOfLines={3}
            >
              {detail}
            </AppText>
          ) : null}
        </View>
        <Elapsed
          start={agentStartMs(agent)}
          durationMs={agent.duration_ms}
          active={isActive(status)}
        />
        <NoliIcon name="chevron" size={12} color={colors.muted} />
      </Touchable>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    wrap: { paddingRight: SPACE.md },
    guide: {
      position: "absolute",
      top: 0,
      bottom: 0,
      width: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
      minHeight: 56,
      paddingVertical: SPACE.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    text: { flex: 1, minWidth: 0, gap: 2 },
    titleLine: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    shrink: { flexShrink: 1 },
  }),
);
