import type { QueuedMessage } from "@melonsmasher/noli-contracts";
import { imageUrl } from "@melonsmasher/noli-presentation/composer";
import { useState } from "react";
import { Image, ScrollView, StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { ContextMenu } from "../../ui/ContextMenu";
import { SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { ComposerButton, Dock, DockRow } from "./controls";
import { ComposerIcon } from "./icons";
import { HOLD_REASON, QUEUE_PAGE_ROWS, queueMoveTarget, queuePreview } from "./queue";
import type { ComposerController } from "./useComposer";

type MoveChoice = "top" | "up" | "down" | "bottom";

/**
 * The server-owned queue above the box (desktop `Composer.svelte:834-872`):
 * collapsible, paged 20 rows at a time; each row edits in the composer,
 * steers now while a turn runs, or is removed. Long-press (or the VoiceOver /
 * TalkBack actions) moves a row; every change carries the revision shown.
 */
export function QueuePanel({ composer }: { readonly composer: ComposerController }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { queue, queueAvailable, edit, mode, canSteer, pending } = composer;
  const count = queue.items.length;
  const [expanded, setExpanded] = useState(true);
  const [limit, setLimit] = useState(QUEUE_PAGE_ROWS);
  if (!queue.held && count === 0) return null;
  const visible = queue.items.slice(0, limit);
  const hidden = count - visible.length;
  const ids = queue.items.map((message) => message.id);

  const move = (message: QueuedMessage, choice: MoveChoice) => {
    const from = ids.indexOf(message.id);
    const destination =
      choice === "top" ? 0 : choice === "bottom" ? count - 1 : from + (choice === "up" ? -1 : 1);
    const before = queueMoveTarget(ids, message.id, destination);
    if (before === undefined) return;
    if (destination >= limit) setLimit(destination + 1);
    void composer.queueAction({ kind: "move", id: message.id, beforeId: before });
  };

  return (
    <Dock
      accessibilityLabel={`${count} queued message${count === 1 ? "" : "s"}`}
      testID="composer.queue"
    >
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={expanded ? "Collapse queued messages" : "Expand queued messages"}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={styles.toggle}
        testID="composer.queue.toggle"
      >
        <ComposerIcon name="queue" color={colors.muted} size={15} />
        <AppText variant="label" tone="muted" style={styles.title}>
          Queued
        </AppText>
        <View style={styles.count}>
          <AppText variant="caption" tone="text2" accessibilityLiveRegion="polite">
            {count}
          </AppText>
        </View>
        <ComposerIcon
          name={expanded ? "chevronUp" : "chevronDown"}
          color={colors.muted}
          size={14}
        />
      </Touchable>
      {queue.held ? (
        <DockRow
          actions={
            <ComposerButton
              icon="play"
              label="Resume"
              accessibilityLabel="Resume queue"
              disabled={!queueAvailable || pending.includes("")}
              busy={pending.includes("")}
              onPress={() => void composer.queueAction({ kind: "resume" })}
              testID="composer.queue.resume"
            />
          }
        >
          <AppText variant="footnote" tone="muted" accessibilityRole="text">
            Queue held after {HOLD_REASON[queue.held]}.
          </AppText>
        </DockRow>
      ) : null}
      {expanded ? (
        <ScrollView style={styles.list} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {visible.map((message, index) => {
            const editing = edit?.id === message.id;
            const saving = pending.includes(message.id);
            const preview = queuePreview(message.context_source ?? message.text);
            return (
              <ContextMenu<MoveChoice>
                key={message.id}
                trigger="longPress"
                title="Move queued message"
                items={[
                  { id: "top", title: "Move to top", disabled: !queueAvailable || index === 0 },
                  { id: "up", title: "Move up", disabled: !queueAvailable || index === 0 },
                  {
                    id: "down",
                    title: "Move down",
                    disabled: !queueAvailable || index === count - 1,
                  },
                  {
                    id: "bottom",
                    title: "Move to bottom",
                    disabled: !queueAvailable || index === count - 1,
                  },
                ]}
                onSelect={(choice) => move(message, choice)}
              >
                <View
                  style={[
                    styles.row,
                    editing && { borderColor: colors.accent, backgroundColor: colors.accentSoft },
                  ]}
                  accessible
                  accessibilityLabel={`Queued message ${index + 1}: ${preview}${saving ? ", saving" : ""}`}
                  accessibilityActions={[
                    { name: "moveUp", label: "Move up" },
                    { name: "moveDown", label: "Move down" },
                  ]}
                  onAccessibilityAction={(event) =>
                    move(message, event.nativeEvent.actionName === "moveUp" ? "up" : "down")
                  }
                  testID={`composer.queue.row.${message.id}`}
                >
                  {message.images?.length ? (
                    <View style={styles.images}>
                      {message.images.map((image, imageIndex) => (
                        <Image
                          key={imageIndex}
                          source={{ uri: imageUrl(image) }}
                          style={styles.thumb}
                          accessibilityLabel={image.name}
                        />
                      ))}
                    </View>
                  ) : null}
                  <AppText variant="footnote" tone="text2" numberOfLines={1} style={styles.preview}>
                    {preview}
                  </AppText>
                  {saving ? (
                    <AppText variant="caption" tone="muted" accessibilityRole="text">
                      Saving…
                    </AppText>
                  ) : null}
                  {editing ? (
                    <ComposerButton
                      label="Cancel"
                      accessibilityLabel="Cancel editing queued message"
                      compact
                      disabled={mode.sending}
                      onPress={composer.cancelEdit}
                    />
                  ) : (
                    <ComposerButton
                      icon="pencil"
                      accessibilityLabel="Edit queued message"
                      compact
                      disabled={!queueAvailable || mode.sending}
                      onPress={() => composer.startEdit(message)}
                      testID={`composer.queue.edit.${message.id}`}
                    />
                  )}
                  <ComposerButton
                    icon="sendNow"
                    accessibilityLabel="Send queued message now"
                    accessibilityHint={
                      mode.running
                        ? "Sends it as a steer to the running turn"
                        : "There is no running turn to steer"
                    }
                    compact
                    disabled={!queueAvailable || !mode.running || !canSteer}
                    onPress={() => void composer.steerQueued(message.id)}
                    testID={`composer.queue.steer.${message.id}`}
                  />
                  <ComposerButton
                    icon="close"
                    accessibilityLabel="Remove queued message"
                    compact
                    disabled={!queueAvailable}
                    onPress={() => void composer.queueAction({ kind: "remove", id: message.id })}
                    testID={`composer.queue.remove.${message.id}`}
                  />
                </View>
              </ContextMenu>
            );
          })}
          {hidden > 0 ? (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={`+${hidden} more queued messages, show ${Math.min(hidden, QUEUE_PAGE_ROWS)}`}
              onPress={() => setLimit(visible.length + QUEUE_PAGE_ROWS)}
              style={styles.more}
            >
              <AppText variant="caption" tone="muted">
                +{hidden} more
              </AppText>
            </Touchable>
          ) : null}
        </ScrollView>
      ) : null}
    </Dock>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    toggle: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, minHeight: TOUCH_TARGET },
    title: { flex: 1 },
    count: {
      minWidth: 20,
      paddingHorizontal: 5,
      borderRadius: 4,
      backgroundColor: colors.card,
      alignItems: "center",
    },
    list: { maxHeight: 200 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xxs,
      minHeight: TOUCH_TARGET,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.groupedSection,
      paddingLeft: SPACE.xs,
    },
    images: { flexDirection: "row", gap: 4 },
    thumb: { width: 22, height: 22, borderRadius: 4 },
    preview: { flex: 1, minWidth: 0 },
    more: { minHeight: TOUCH_TARGET, justifyContent: "center", paddingHorizontal: SPACE.xs },
  }),
);
