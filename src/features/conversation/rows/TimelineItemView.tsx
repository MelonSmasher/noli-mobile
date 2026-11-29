import type { PromptState } from "@melonsmasher/noli-contracts";
import { imageUrl } from "@melonsmasher/noli-presentation/composer";
import { compactNumber } from "@melonsmasher/noli-presentation/metrics";
import {
  deliveryLabel,
  longPrompt,
  promptStatus,
  receiptStatus,
  type ConversationItem,
  type MessageAnnotation,
  type TurnFiles as TurnFilesData,
} from "@melonsmasher/noli-presentation/timeline";
import { memo, useState, type ReactNode } from "react";
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Path, Svg } from "react-native-svg";

import { NoliIcon, StatusGlyph } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { RADII, SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { MONO } from "../../../ui/typography";
import { useConversationEnvironment } from "../conversation-context";
import { Markdown } from "../markdown/Markdown";
import { Caret, CopyButton, DisclosureHead } from "../parts";
import { useConversationState, useDisclosure, useRowId } from "../state/timeline-state";
import { AttachmentCard, ImagePreview } from "./AttachmentCard";
import { clockTime } from "./format";
import { InputCard } from "./InputCard";
import { ProviderErrorCard } from "./ProviderErrorCard";
import { SubagentReport } from "./SubagentCards";
import { TaskSnapshotCard } from "./TaskSnapshotCard";
import { TurnFiles } from "./TurnFiles";

/** What a prompt's glyph says while it is not yet sent (desktop TimelineItemView). */
const PROMPT_STATE_LABEL: Record<Exclude<PromptState, "sent">, string> = {
  pending: "Sending",
  delivering: "Delivering",
  cancelled: "Cancelled before it was delivered",
  unknown: "May not have been delivered",
  failed: "Couldn't send",
};

/** What a message receipt's glyph says (desktop TimelineItemView `RECEIPT_LABEL`). */
export const RECEIPT_LABEL: Record<NonNullable<MessageAnnotation["receipt"]>, string> = {
  sending: "Sending",
  delivered: "Delivered",
  queued: "Waiting to be received",
  partial: "Only some recipients received this",
  failed: "Couldn't deliver",
  unknown: "May not have been delivered",
  saved: "Saved",
};

/**
 * A receipt's one glyph; its region announces changes (sending → failed),
 * which the glyph's label carries.
 */
function ReceiptGlyph({
  receipt,
}: {
  readonly receipt: NonNullable<MessageAnnotation["receipt"]>;
}) {
  return (
    <View accessibilityLiveRegion="polite">
      <StatusGlyph kind={receiptStatus(receipt)} label={RECEIPT_LABEL[receipt]} size={14} />
    </View>
  );
}

/** Desktop's steer and follow-up glyphs (TimelineItemView.svelte `.delivery-indicator`). */
function DeliveryGlyph({
  delivery,
  color,
}: {
  readonly delivery: "steer" | "follow_up";
  readonly color: string;
}) {
  return (
    <Svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path
        d={
          delivery === "steer"
            ? "M5 20v-9a4 4 0 0 1 4-4h11m-5-5 5 5-5 5"
            : "M3 6h12M3 12h12M3 18h8M18 15v6M15 18h6"
        }
      />
    </Svg>
  );
}

/** The user's own text: folded past `longPrompt`, with Show full message / Show less. */
function PromptText({ id, text }: { readonly id: string; readonly text: string }) {
  const [open, setOpen] = useDisclosure(`prompt:${id}`);
  const long = longPrompt(text);
  const folded = long && !open;
  return (
    <>
      <View style={folded ? styles.folded : null}>
        <Markdown source={text} />
      </View>
      {long ? (
        <Touchable
          accessibilityRole="button"
          accessibilityState={{ expanded: !folded }}
          onPress={() => setOpen(folded)}
          hitSlop={10}
        >
          <AppText variant="caption" tone="text2" weight="medium" style={styles.disclosure}>
            {folded ? "Show full message" : "Show less"}
          </AppText>
        </Touchable>
      ) : null}
    </>
  );
}

function BranchButton({ onPress }: { readonly onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel="Branch thread from here"
      onPress={onPress}
      hitSlop={10}
      style={styles.meta}
    >
      <NoliIcon name="branch" size={12} color={colors.muted} />
    </Touchable>
  );
}

function Thumbnail({ uri, name }: { readonly uri: string; readonly name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Touchable
        accessibilityRole="imagebutton"
        accessibilityLabel={`View ${name}`}
        onPress={() => setOpen(true)}
      >
        <Image
          source={{ uri }}
          style={styles.thumbnail}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      </Touchable>
      {open ? <ImagePreview uri={uri} name={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export interface TimelineItemViewProps {
  readonly item: ConversationItem;
  readonly annotation?: MessageAnnotation;
  /** The turn's recorded file changes, under its final answer. */
  readonly changedFiles?: TurnFilesData;
  /** The final answer of a finished turn: it carries Copy and its time (T3's terminal message). */
  readonly terminal?: boolean;
}

/**
 * One durable timeline item (desktop TimelineItemView.svelte), by body kind:
 * prompts and injected messages in one bubble with their meta below it,
 * assistant prose unbubbled (T3's feed layout, Noli's elements) with Copy
 * and the time under a turn's final answer, child briefs and reports,
 * compaction, interrupt and marker dividers, task snapshots, input history,
 * attachments, turn endings, and "Noli can't show this item yet" for
 * anything newer than this app.
 */
export const TimelineItemView = memo(function TimelineItemView({
  item,
  annotation,
  changedFiles,
  terminal = false,
}: TimelineItemViewProps) {
  const { colors } = useTheme();
  const environment = useConversationEnvironment();
  const body = item.body;
  const branch =
    !environment.readOnly &&
    environment.openBranch &&
    item.entry_id &&
    (body.kind === "prompt" || body.kind === "user_message")
      ? () => environment.openBranch!(item)
      : null;

  if (item.presentation && body.kind === "assistant") {
    const brief = item.presentation === "brief";
    return (
      <View
        style={[
          styles.document,
          {
            borderColor: brief ? colors.border : colors.accent,
            backgroundColor: brief ? colors.card : colors.accentSoft,
          },
        ]}
        accessibilityLabel={brief ? "Brief" : "Report"}
      >
        <View style={styles.documentHead}>
          <NoliIcon name={brief ? "book-open" : "check"} size={15} color={colors.muted} />
          <AppText variant="micro" weight="bold" style={styles.documentLabel}>
            {brief ? "BRIEF" : "REPORT"}
          </AppText>
        </View>
        {body.blocks.map((block, index) =>
          block.type === "text" ? (
            brief ? (
              <Markdown key={index} source={block.text} />
            ) : (
              <SubagentReport key={index} source={block.text} />
            )
          ) : null,
        )}
      </View>
    );
  }

  switch (body.kind) {
    case "prompt": {
      const pending = body.state === "pending" || body.state === "delivering";
      const delivery = deliveryLabel(body.delivery, body.state);
      return (
        <UserMessage
          above={
            delivery && body.delivery !== "prompt" ? (
              <DeliveryMarker delivery={body.delivery} label={delivery} />
            ) : null
          }
          bubbleStyle={[
            pending && styles.pending,
            body.state === "failed" && { borderWidth: 1, borderColor: colors.bad },
          ]}
          busy={pending}
          testID={`prompt.${item.id}`}
          meta={
            <>
              <AppText variant="caption" tone="muted">
                {clockTime(item.created_ms)}
              </AppText>
              <CopyButton text={() => body.text} label="Copy full message" />
              {branch ? <BranchButton onPress={branch} /> : null}
              {body.state !== "sent" ? (
                <View accessibilityLiveRegion="polite">
                  <StatusGlyph
                    kind={promptStatus(body.state)}
                    label={PROMPT_STATE_LABEL[body.state]}
                    size={14}
                  />
                </View>
              ) : null}
              {environment.cancelPending &&
              !environment.readOnly &&
              body.state === "pending" &&
              item.turn_id ? (
                <Touchable
                  accessibilityRole="button"
                  accessibilityLabel="Cancel pending message"
                  onPress={() => environment.cancelPending!(item)}
                  hitSlop={10}
                  style={styles.cancel}
                >
                  <NoliIcon name="x" size={12} color={colors.muted} />
                  <AppText variant="caption" tone="muted">
                    Cancel
                  </AppText>
                </Touchable>
              ) : null}
            </>
          }
          after={body.error ? <ProviderErrorCard id={item.id} error={body.error} /> : null}
        >
          {body.images?.length ? (
            <View style={styles.images}>
              {body.images.map((image, index) => (
                <Thumbnail key={index} uri={imageUrl(image)} name={image.name} />
              ))}
            </View>
          ) : null}
          <PromptText id={item.id} text={body.text} />
        </UserMessage>
      );
    }
    case "user_message":
      return (
        <UserMessage
          above={
            annotation ? (
              <AppText variant="caption" tone="muted">
                {annotation.label}
              </AppText>
            ) : null
          }
          testID={`message.${item.id}`}
          meta={
            <>
              <AppText variant="caption" tone="muted">
                {clockTime(item.created_ms)}
              </AppText>
              <CopyButton text={() => body.text} label="Copy full message" />
              {branch ? <BranchButton onPress={branch} /> : null}
              {/* Only a receipt that needs a look: never a "delivered" tick. */}
              {annotation?.receipt && receiptStatus(annotation.receipt) !== "done" ? (
                <ReceiptGlyph receipt={annotation.receipt} />
              ) : null}
            </>
          }
        >
          <PromptText id={item.id} text={body.text} />
        </UserMessage>
      );
    case "assistant": {
      const note = annotation?.kind === "note";
      const directed = annotation?.kind === "communication";
      const outgoing =
        annotation?.exchange?.from === "@current" ||
        annotation?.exchange?.from === item.conversationContext?.agentId;
      return (
        <View
          style={[
            styles.blocks,
            note && [styles.note, { borderLeftColor: colors.border }],
            directed && [
              styles.directed,
              {
                borderLeftColor: outgoing ? colors.accent : colors.info,
                backgroundColor: outgoing ? colors.accentSoft : colors.infoSoft,
              },
            ],
          ]}
          testID={`assistant.${item.id}`}
        >
          {annotation ? (
            <View style={styles.annotation}>
              <AppText variant="caption" tone="muted" style={note ? styles.italic : null}>
                {annotation.label}
              </AppText>
              {annotation.receipt ? <ReceiptGlyph receipt={annotation.receipt} /> : null}
            </View>
          ) : null}
          <View style={body.aborted ? styles.aborted : null}>
            {body.blocks.map((block, index) =>
              block.type === "text" ? (
                <Markdown key={index} source={block.text} />
              ) : block.type === "image" ? (
                <Thumbnail
                  key={index}
                  uri={`data:${block.mime_type};base64,${block.data}`}
                  name="Assistant image"
                />
              ) : null,
            )}
          </View>
          {annotation?.detail ? <ReceiptDetails id={item.id} detail={annotation.detail} /> : null}
          {body.aborted ? (
            <AppText variant="caption" tone="muted">
              You stopped the agent
            </AppText>
          ) : null}
          {body.error ? <ProviderErrorCard id={item.id} error={body.error} /> : null}
          {terminal ? <AnswerMeta item={item} /> : null}
          {changedFiles ? <TurnFiles id={item.id} files={changedFiles} /> : null}
        </View>
      );
    }
    case "tool_result":
    case "bash":
      // Tool results and shell commands are activity entries (ActivityDrawer), never rows of their own.
      return null;
    case "compaction":
      return <Compaction id={item.id} body={body} />;
    case "marker":
      return (
        <AppText variant="caption" tone="muted" style={styles.marker}>
          {body.text}
        </AppText>
      );
    case "task_snapshot":
      return <TaskSnapshotCard id={item.id} change={body.change} />;
    case "input":
      return <InputCard body={body} />;
    case "attachment":
      return <AttachmentCard body={body} />;
    case "turn_ended":
      if (body.end === "interrupted") {
        const reason =
          body.error && body.error !== "Interrupted by user"
            ? body.error.trim().split(/\r?\n/).find(Boolean)
            : undefined;
        return (
          <Divider
            label={reason ? `Run interrupted · ${reason}` : "Run interrupted"}
            tone="bad"
            testID={`interrupted.${item.id}`}
          />
        );
      }
      if (body.end === "failed")
        return (
          <ProviderErrorCard
            id={item.id}
            error={body.error || "The agent stopped with an error"}
            retryable={body.retryable}
          />
        );
      return null;
    case "unrecognized":
      return <Unrecognized kind={body.native_kind} />;
    default: {
      // A body kind newer than this app's contracts: shown, never a crash.
      const newer: object = body;
      return <Unrecognized kind={"kind" in newer ? String(newer.kind) : "unknown"} />;
    }
  }
});

function Unrecognized({ kind }: { readonly kind: string }) {
  return (
    <AppText variant="caption" tone="muted" style={styles.marker}>
      {"Noli can't show this item yet: "}
      <AppText variant="caption" tone="muted" mono>
        {kind}
      </AppText>
    </AppText>
  );
}

function ReceiptDetails({ id, detail }: { readonly id: string; readonly detail: string }) {
  const [open, setOpen] = useDisclosure(`receipt:${id}`);
  return (
    <View>
      <DisclosureHead
        open={open}
        onToggle={() => setOpen(!open)}
        accessibilityLabel="Delivery details"
        style={styles.inlineHead}
      >
        <AppText variant="caption" tone="muted">
          Delivery details
        </AppText>
        <Caret open={open} />
      </DisclosureHead>
      {open ? (
        <AppText variant="caption" tone="muted" selectable style={styles.mono}>
          {detail}
        </AppText>
      ) : null}
    </View>
  );
}

type Body<K extends ConversationItem["body"]["kind"]> = Extract<
  ConversationItem["body"],
  { kind: K }
>;

/**
 * A centred line between hairlines (T3 `TimelineSystemDivider`): a
 * compaction or an interrupted run. With `onToggle` it is the
 * disclosure for what sits behind it.
 */
function Divider({
  label,
  tone = "muted",
  icon,
  open,
  onToggle,
  testID,
}: {
  readonly label: string;
  readonly tone?: "muted" | "bad";
  readonly icon?: "minimize";
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const line = [styles.line, { backgroundColor: tone === "bad" ? colors.bad : colors.border }];
  const content = (
    <>
      <View style={line} />
      <View style={styles.dividerLabel}>
        {icon ? <NoliIcon name={icon} size={12} color={colors[tone]} /> : null}
        <AppText variant="caption" tone={tone} numberOfLines={2} style={styles.dividerText}>
          {label}
        </AppText>
        {onToggle ? <Caret open={!!open} /> : null}
      </View>
      <View style={line} />
    </>
  );
  return onToggle ? (
    <DisclosureHead
      open={!!open}
      onToggle={onToggle}
      accessibilityLabel={label}
      style={styles.divider}
      {...(testID ? { testID } : {})}
    >
      {content}
    </DisclosureHead>
  ) : (
    <View style={styles.divider} accessible accessibilityLabel={label} testID={testID}>
      {content}
    </View>
  );
}

/** T3's compaction divider in sentence case; the summary opens from it. */
function Compaction({ id, body }: { readonly id: string; readonly body: Body<"compaction"> }) {
  const [open, setOpen] = useDisclosure(`summary:${id}`);
  const label = `Context compacted${body.tokens_before ? ` from ${compactNumber(body.tokens_before)} tokens` : ""}`;
  return (
    <View style={styles.compaction}>
      <Divider
        label={label}
        icon="minimize"
        {...(body.summary ? { open, onToggle: () => setOpen(!open) } : {})}
        testID={`compaction.${id}`}
      />
      {body.summary && open ? <Markdown source={body.summary} variant="footnote" /> : null}
    </View>
  );
}

/**
 * The user's own message (T3 mobile `ThreadFeed` user row): a steer or
 * follow-up marker, or who sent it, above one bubble style for prompts and
 * native messages alike; below it, outside the bubble and always shown on a
 * phone, the time, Copy, Branch and a status only when it needs a look.
 */
function UserMessage({
  above,
  children,
  meta,
  after,
  bubbleStyle,
  busy = false,
  testID,
}: {
  readonly above: ReactNode;
  readonly children: ReactNode;
  readonly meta: ReactNode;
  readonly after?: ReactNode;
  readonly bubbleStyle?: StyleProp<ViewStyle>;
  readonly busy?: boolean;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.user}>
      {above ? <View style={styles.userAbove}>{above}</View> : null}
      <View
        style={[styles.bubble, { backgroundColor: colors.userBubble }, bubbleStyle]}
        accessibilityState={{ busy }}
        testID={testID}
      >
        {children}
      </View>
      <View style={styles.userMeta} testID={`${testID}.meta`}>
        {meta}
      </View>
      {after ? <View style={styles.userAfter}>{after}</View> : null}
    </View>
  );
}

/** "↪ Steer" or "Follow-up" above the bubble; its label says how it reached the agent. */
function DeliveryMarker({
  delivery,
  label,
}: {
  readonly delivery: "steer" | "follow_up";
  readonly label: string;
}) {
  const { colors } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={styles.delivery}
      testID={`delivery.${delivery}`}
    >
      <DeliveryGlyph delivery={delivery} color={colors.muted} />
      <AppText variant="caption" tone="muted">
        {delivery === "steer" ? "Steer" : "Follow-up"}
      </AppText>
    </View>
  );
}

/**
 * Under a finished turn's final answer (T3 `TimelineAssistantRows` meta, its
 * mobile row always shown): Copy for the whole reply, its time, then the
 * model behind •••.
 */
function AnswerMeta({ item }: { readonly item: ConversationItem }) {
  const state = useConversationState();
  const rowId = useRowId();
  const [modelOpen, setModelOpen] = useState(false);
  const body = item.body;
  const model = body.kind === "assistant" ? body.model : null;
  const fragment =
    body.kind === "assistant"
      ? body.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n\n")
      : "";
  // The whole reply when the feed knows it; an image-only reply has nothing to copy.
  const reply = (rowId ? state.replyText(rowId) : null) ?? fragment;
  return (
    <View style={styles.answerMeta} testID={`answer.${item.id}.meta`}>
      {reply.trim() ? <CopyButton text={() => reply} label="Copy reply" /> : null}
      <AppText variant="caption" tone="muted">
        {clockTime(item.created_ms)}
      </AppText>
      {model ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={
            modelOpen ? `Model ${model}. Hide message details` : "Show message details"
          }
          onPress={() => setModelOpen(!modelOpen)}
          hitSlop={12}
          style={styles.model}
        >
          {modelOpen ? (
            <AppText variant="caption" tone="muted" mono numberOfLines={1}>
              {model}
            </AppText>
          ) : (
            <AppText variant="caption" tone="muted" aria-hidden>
              •••
            </AppText>
          )}
        </Touchable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  user: { alignItems: "flex-end", gap: SPACE.xxs },
  userAbove: { maxWidth: "85%", alignItems: "flex-end" },
  bubble: {
    maxWidth: "85%",
    minWidth: 0,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    gap: SPACE.xxs,
  },
  pending: { opacity: 0.75 },
  folded: { maxHeight: 176, overflow: "hidden" },
  disclosure: { paddingVertical: 6 },
  images: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs, marginBottom: SPACE.xs },
  thumbnail: { width: 160, height: 120, borderRadius: RADII.input },
  userMeta: {
    maxWidth: "85%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  userAfter: { alignSelf: "stretch" },
  delivery: { flexDirection: "row", alignItems: "center", gap: 4 },
  meta: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  cancel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    minHeight: 24,
  },
  blocks: { gap: SPACE.xs, width: "100%" },
  note: { borderLeftWidth: 2, paddingLeft: 14 },
  directed: {
    borderLeftWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopRightRadius: 9,
    borderBottomRightRadius: 9,
  },
  annotation: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs },
  italic: { fontStyle: "italic" },
  aborted: { opacity: 0.8, gap: SPACE.sm },
  answerMeta: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 },
  model: { minHeight: 24, justifyContent: "center", flexShrink: 1 },
  document: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 16, gap: SPACE.sm },
  documentHead: { flexDirection: "row", alignItems: "center", gap: 7 },
  documentLabel: { letterSpacing: 0.8 },
  result: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 9, overflow: "hidden" },
  pre: {
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  mono: { fontFamily: MONO.fontFamily },
  compaction: { gap: SPACE.xxs },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 6,
    minHeight: 24,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerLabel: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  dividerText: { textAlign: "center", flexShrink: 1 },
  marker: { textAlign: "center", paddingVertical: 2 },
  inlineHead: { paddingHorizontal: 0, alignSelf: "flex-start", minHeight: 28 },
});
