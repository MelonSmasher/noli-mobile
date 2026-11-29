import {
  exchangeStatus,
  type AgentExchangeRow,
  type StreamDraft,
} from "@melonsmasher/noli-presentation/timeline";
import { memo } from "react";
import { StyleSheet, View } from "react-native";

import { StreamingCursor } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { splitStreaming } from "../markdown/lexer";
import { Markdown } from "../markdown/Markdown";
import { ActivityIcon, LABEL_INSET, RowHead } from "../parts";
import { useDisclosure } from "../state/timeline-state";
import { clockTime } from "./format";
import { TimelineItemView } from "./TimelineItemView";

/** A text block still growing: its complete blocks render once, only the tail re-renders per delta. */
function StreamingText({ text }: { readonly text: string }) {
  const { settled, tail } = splitStreaming(text);
  return (
    <>
      {settled ? <Markdown source={settled} /> : null}
      {tail ? <Markdown source={tail} settled={false} /> : null}
    </>
  );
}

/**
 * A reply still streaming (desktop StreamDraftView.svelte): Markdown per text
 * block, the dot-matrix cursor ⠇ while it streams, 0.85 opacity once the
 * stream ended and the durable message has not replaced it yet. Tool argument
 * blocks are never parsed here: their proposed edits arrive as server previews.
 */
export const StreamDraftView = memo(function StreamDraftView({
  draft,
}: {
  readonly draft: StreamDraft;
}) {
  const last = draft.blocks.length - 1;
  return (
    <View
      style={[styles.draft, draft.ended && styles.ended]}
      accessibilityLabel={draft.ended ? undefined : "Assistant is replying"}
      accessibilityLiveRegion="polite"
      testID={`draft.${draft.messageId}`}
    >
      {draft.blocks.map((block, index) =>
        block?.kind !== "text" ? null : draft.ended || index < last ? (
          <Markdown key={index} source={block.text} />
        ) : (
          <StreamingText key={index} text={block.text} />
        ),
      )}
      {!draft.ended ? <StreamingCursor testID={`draft.${draft.messageId}.cursor`} /> : null}
    </View>
  );
});

/**
 * Messages exchanged between agents within a turn (desktop
 * AgentMessageThread.svelte): "A ↔ B", count and latest preview; opens to the
 * messages with their delivery receipts.
 */
export const AgentExchange = memo(function AgentExchange({
  exchange,
}: {
  readonly exchange: AgentExchangeRow;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useDisclosure(exchange.id);
  // One glyph for the exchange's receipts, in words that say what needs the reader.
  const glyph = exchangeStatus(
    exchange.messages.flatMap((message) =>
      message.annotation?.receipt ? [message.annotation.receipt] : [],
    ),
  );
  const body = exchange.messages.at(-1)?.item.body;
  const preview =
    body?.kind === "assistant"
      ? body.blocks
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  return (
    <View testID={`exchange.${exchange.id}`}>
      <RowHead
        icon={<ActivityIcon name="chat" />}
        status={glyph ? { kind: glyph.status, label: glyph.label } : null}
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel={`${exchange.participants[0]} and ${exchange.participants[1]}, ${exchange.messages.length} messages`}
        testID={`exchange.${exchange.id}.head`}
      >
        <AppText variant="footnote" weight="medium" tone="text2">
          {`${exchange.participants[0]} ↔ ${exchange.participants[1]}`}
        </AppText>
        <View style={[styles.count, { backgroundColor: colors.groupedSection }]}>
          <AppText variant="micro" tone="muted" mono>
            {String(exchange.messages.length)}
          </AppText>
        </View>
        <AppText variant="footnote" tone="muted" numberOfLines={1} style={styles.path}>
          {preview}
        </AppText>
      </RowHead>
      {open ? (
        <View
          style={[styles.messages, { borderLeftColor: colors.borderStrong }]}
          accessibilityRole="list"
        >
          {exchange.messages.map((message) => (
            <View key={message.id} style={styles.message}>
              <AppText variant="micro" tone="muted">
                {clockTime(message.item.created_ms)}
              </AppText>
              <TimelineItemView item={message.item} annotation={message.annotation} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  path: { flex: 1 },
  draft: { gap: SPACE.sm },
  ended: { opacity: 0.85 },
  count: { borderRadius: 5, paddingHorizontal: 5 },
  messages: {
    marginLeft: LABEL_INSET - 10,
    paddingLeft: 10,
    borderLeftWidth: StyleSheet.hairlineWidth,
    gap: SPACE.sm,
  },
  message: { gap: 2 },
});
