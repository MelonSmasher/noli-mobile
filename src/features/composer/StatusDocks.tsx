import type { AutoModelDecision } from "@melonsmasher/noli-contracts";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { splitSource } from "./chips";
import { ComposerButton, Dock, DockRow } from "./controls";
import { ComposerIcon } from "./icons";
import type { ComposerPort, ComposerRecovery } from "./port";
import { queuePreview } from "./queue";
import type { ComposerMessage } from "./useComposer";

/** Why a send did not go through, in the user's terms (`DraftRecovery.kind`). */
export function recoveryReason(recovery: ComposerRecovery["recovery"]): string {
  if (recovery.kind === "rejected")
    return `Not sent: ${recovery.message ?? "the machine refused this message."}`;
  if (recovery.kind === "not_received") return "Not sent: the machine never received this message.";
  return "Delivery uncertain: the connection dropped before the machine confirmed it. Check the conversation before sending it again.";
}

/**
 * Sends of this draft that did not go through (`draft.recoveries`), oldest
 * first. Nothing is resent on its own: Restore puts the text, chips and
 * attachments back into the composer, Discard drops them. With `onRetry`, a
 * send the machine confirmed it never received can also be retried under its
 * own command id (an uncertain one can't be, safely).
 */
export function RecoveryDock({
  port,
  disabled,
  onRetry,
}: {
  readonly port: ComposerPort;
  readonly disabled: boolean;
  readonly onRetry?: (commandId: string) => void;
}) {
  const recoveries = port.draft?.recoveries ?? [];
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  if (!recoveries.length) return null;
  const act = async (id: number, action: "restore" | "discard") => {
    setBusy(id);
    setError("");
    try {
      await (action === "restore" ? port.restoreRecovery(id) : port.discardRecovery(id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dock tone="warn" accessibilityLabel="Messages that were not sent" testID="composer.recoveries">
      {recoveries.map((recovered) => {
        const preview = queuePreview(splitSource(recovered.text).prose) || "Attachments only";
        const files = recovered.attachments.length;
        return (
          <DockRow
            key={recovered.id}
            actions={
              <>
                <ComposerButton
                  icon="restore"
                  label="Restore"
                  accessibilityLabel={`Restore unsent message: ${preview}`}
                  disabled={disabled || busy !== null}
                  busy={busy === recovered.id}
                  onPress={() => void act(recovered.id, "restore")}
                  testID={`composer.recovery.restore.${recovered.id}`}
                />
                {onRetry &&
                recovered.commandId !== null &&
                recovered.recovery.kind === "not_received" ? (
                  <ComposerButton
                    icon="send"
                    label="Retry"
                    accessibilityLabel={`Retry unsent message: ${preview}`}
                    disabled={disabled || busy !== null}
                    onPress={() => onRetry(recovered.commandId!)}
                    testID={`composer.recovery.retry.${recovered.id}`}
                  />
                ) : null}
                <ComposerButton
                  icon="trash"
                  accessibilityLabel={`Discard unsent message: ${preview}`}
                  disabled={busy !== null}
                  onPress={() => void act(recovered.id, "discard")}
                  testID={`composer.recovery.discard.${recovered.id}`}
                />
              </>
            }
          >
            <AppText variant="footnote" tone="warn" accessibilityRole="alert">
              {recoveryReason(recovered.recovery)}
            </AppText>
            <AppText variant="caption" tone="text2" numberOfLines={1}>
              {preview}
              {files ? ` · ${files} attachment${files === 1 ? "" : "s"}` : ""}
            </AppText>
          </DockRow>
        );
      })}
      {error ? (
        <AppText variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}
    </Dock>
  );
}

/** The composer's own errors and notices (desktop error dock), each dismissable. */
export function MessageDock({
  messages,
  onDismiss,
}: {
  readonly messages: readonly ComposerMessage[];
  readonly onDismiss: (id: number) => void;
}) {
  if (!messages.length) return null;
  const bad = messages.some((message) => message.tone === "bad");
  return (
    <Dock
      tone={bad ? "bad" : "neutral"}
      accessibilityLabel="Draft errors"
      testID="composer.messages"
    >
      {messages.map((message) => (
        <DockRow
          key={message.id}
          actions={
            <ComposerButton
              label="Dismiss"
              accessibilityLabel="Dismiss"
              compact
              onPress={() => onDismiss(message.id)}
            />
          }
        >
          <AppText
            variant="footnote"
            tone={message.tone === "bad" ? "bad" : "text2"}
            accessibilityRole={message.tone === "bad" ? "alert" : "text"}
          >
            {message.message}
          </AppText>
        </DockRow>
      ))}
    </Dock>
  );
}

/** The machine is offline: drafting works, sending does not (desktop offline dock). */
export function OfflineDock({ port }: { readonly port: ComposerPort }) {
  const { colors } = useTheme();
  const styles = useStyles();
  if (port.online) return null;
  return (
    <Dock tone="warn" accessibilityLabel="Machine offline" testID="composer.offline">
      <DockRow
        actions={
          <ComposerButton
            label="Reconnect"
            accessibilityLabel={`Reconnect ${port.machineLabel}`}
            onPress={port.reconnect}
          />
        }
      >
        <View style={styles.inline}>
          <ComposerIcon name="offline" color={colors.warnText} size={14} />
          <AppText variant="footnote" tone="warn" accessibilityRole="text" style={styles.flex}>
            {port.machineLabel} is offline. Showing the last known conversation; you can keep
            drafting, but messages can&apos;t be sent until it reconnects.
          </AppText>
        </View>
      </DockRow>
    </Dock>
  );
}

/** Session-scoped: once shown (or navigated past), a decision notice never returns. */
const shownDecisions = new Set<string>();
export const AUTO_DECISION_MS = 4000;

function decisionLabel(value: string): string {
  const label = value.replace(/[_-]/g, " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Desktop's Auto Inference selection notice, shown once for 4 s per decision. */
export function AutoDecisionNotice({ port }: { readonly port: ComposerPort }) {
  const decision: AutoModelDecision | null =
    port.childId === null ? (port.thread?.presentation?.auto_model ?? null) : null;
  const key = decision ? `${port.machineId}/${port.threadId}:${decision.selected_ms}` : null;
  const [offered, setOffered] = useState<string | null>(null);
  const [visible, setVisible] = useState<string | null>(null);
  if (key !== offered) {
    setOffered(key);
    setVisible(key && !shownDecisions.has(key) ? key : null);
  }
  useEffect(() => {
    if (!visible) return;
    shownDecisions.add(visible);
    const timer = setTimeout(() => setVisible(null), AUTO_DECISION_MS);
    return () => clearTimeout(timer);
  }, [visible]);
  if (!decision || visible !== key) return null;
  return (
    <Dock accessibilityLabel="Auto Inference selection" testID="composer.autoDecision">
      <DockRow
        actions={
          <ComposerButton
            label="Dismiss"
            accessibilityLabel="Dismiss Auto Inference selection"
            compact
            onPress={() => setVisible(null)}
          />
        }
      >
        <AppText variant="footnote" tone="text2" numberOfLines={2} accessibilityRole="text">
          <AppText variant="footnote" weight="semibold">
            Auto Inference chose {decision.model.split("/").at(-1)} ·{" "}
            {decisionLabel(decision.thinking)} effort.
          </AppText>{" "}
          {decision.reason}
        </AppText>
      </DockRow>
    </Dock>
  );
}

const useStyles = makeStyles(() =>
  StyleSheet.create({
    inline: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs },
    flex: { flex: 1 },
  }),
);
