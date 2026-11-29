import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { SPACE } from "../../../ui/metrics";
import { canThread, threadRunning } from "../delivery";
import type { ComposerPort } from "../port";

type Action = "compact" | "handoff";

const ACTIONS: Record<
  Action,
  { label: string; detail: string; confirm: string; command: "session.compact" | "session.handoff" }
> = {
  compact: {
    label: "Compact",
    detail: "Summarize history to free context",
    confirm:
      "The agent summarizes this conversation's history to free context. The full transcript stays in Noli.",
    command: "session.compact",
  },
  handoff: {
    label: "Handoff",
    detail: "Write a handoff document, then compact in place",
    confirm:
      "The agent writes a handoff document for this work, then compacts the conversation in place.",
    command: "session.handoff",
  },
};

/**
 * The Session sheet's Compact and Handoff (roadmap §3): each confirmed, then a
 * journaled `session.compact` / `session.handoff`. Both need a live session
 * on a connected machine and the agent's capability; Handoff waits for the
 * running turn to end.
 */
export function SessionActions({ port }: { readonly port: ComposerPort }) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const live = port.live?.process === "live";
  const running = threadRunning(port.thread, port.live);
  const reason = (action: Action): string | null => {
    if (!port.online) return `${port.machineLabel} is offline.`;
    if (!live) return "Available while the agent's session is live.";
    if (!canThread(action, port.thread, port.live, port.online))
      return "This agent does not support it.";
    if (action === "handoff" && running) return "Available once the turn ends";
    return null;
  };
  const run = (action: Action) => {
    const spec = ACTIONS[action];
    Alert.alert(`${spec.label}?`, spec.confirm, [
      { text: "Cancel", style: "cancel" },
      {
        text: spec.label,
        onPress: async () => {
          setBusy(action);
          setError("");
          try {
            const outcome = await port.mutate({ command: spec.command, thread_id: port.threadId });
            if (outcome.state === "failed") setError(outcome.error.message);
            else if (outcome.state === "unresolved")
              setError(`The machine did not confirm ${spec.label}.`);
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };
  return (
    <View style={styles.actions} testID="session.actions">
      {(Object.keys(ACTIONS) as Action[]).map((action) => {
        const why = reason(action);
        return (
          <View key={action} style={styles.action}>
            <Button
              label={ACTIONS[action].label}
              tone="neutral"
              busy={busy === action}
              disabled={why !== null || busy !== null}
              onPress={() => run(action)}
              testID={`session.${action}`}
            />
            <AppText variant="caption" tone="muted" style={styles.flex}>
              {why ?? ACTIONS[action].detail}
            </AppText>
          </View>
        );
      })}
      {error ? (
        <AppText variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { gap: SPACE.xs },
  action: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  flex: { flex: 1 },
});
