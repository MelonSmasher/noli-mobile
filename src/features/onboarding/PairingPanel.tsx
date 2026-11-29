import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Icon } from "../../ui/Icon";
import { SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import type { CommandState } from "./hooks";
import { comparisonOf, PairingComparison, type ComparisonView } from "./PairingComparison";
import type { PairingOutcome } from "./pairing";
import type { MeshPort } from "./port";

export interface PairingPanelProps {
  readonly outcome: PairingOutcome;
  /** This phone's name as the machine shows it. */
  readonly phoneName: string;
  readonly now: number;
  readonly port: MeshPort;
  readonly command: CommandState;
  /** Hides an ended pairing. */
  readonly onDismiss: (requestId: string) => void;
}

/** `m:ss` left in the comparison window, or null once it has passed. */
export function countdown(expiresMs: number, now: number): string | null {
  const left = Math.ceil((expiresMs - now) / 1000);
  if (left <= 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** "I compared…": the phone's own check before it confirms, worded for the view shown. */
function ComparedCheck({
  checked,
  onToggle,
  disabled,
  view,
}: {
  checked: boolean;
  onToggle: () => void;
  disabled: boolean;
  view: ComparisonView;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const label =
    view === "emoji"
      ? "I compared the emoji on both devices and they match, in the same order."
      : "I compared this code on both devices and they match.";
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onToggle}
      style={styles.check}
      testID="pair.compared"
    >
      <View style={[styles.box, checked && styles.boxOn]}>
        {checked ? <Icon name="check" color={colors.onAccent} size={14} /> : null}
      </View>
      <AppText style={styles.checkLabel}>{label}</AppText>
    </Touchable>
  );
}

/**
 * One outgoing pairing, from the comparison to its end. The phone starts it;
 * the machine's owner compares the emoji (or, on an older desktop, the code)
 * and approves there; then this phone compares too and confirms. Until
 * `complete`, nothing is granted.
 */
export function PairingPanel({
  outcome,
  phoneName,
  now,
  port,
  command,
  onDismiss,
}: PairingPanelProps) {
  const styles = useStyles();
  const [compared, setCompared] = useState(false);
  const [view, setView] = useState<ComparisonView>("emoji");
  const { pairing } = outcome;
  const machine = pairing.name;
  const retry = () => {
    onDismiss(pairing.request_id);
    void command.run("pair", () => port.pairStart(pairing.peer_id));
  };

  if (outcome.kind !== "active") {
    const ended = {
      paired: {
        title: `Paired with ${machine}`,
        detail: `This phone now controls ${machine}. Its threads appear in your inbox once it connects.`,
      },
      expired: {
        title: "Pairing expired",
        detail: `The 2-minute window ended before pairing finished. Nothing was granted on ${machine}.`,
      },
      failed: {
        title: "Pairing didn't finish",
        detail: `${machine} rejected the pairing, or the connection closed before it finished. Nothing was granted. If the emoji or codes didn't match, don't try again: check that you picked the right machine.`,
      },
      cancelled: {
        title: "Pairing cancelled",
        detail: "You cancelled it on this phone. Nothing was granted.",
      },
    }[outcome.kind];
    return (
      <Card testID={`pair.ended.${outcome.kind}`}>
        <View style={styles.body}>
          <AppText variant="headline" weight="bold" accessibilityRole="header">
            {ended.title}
          </AppText>
          <AppText tone="text2" testID="pair.outcome">
            {ended.detail}
          </AppText>
          {outcome.kind === "failed" ? (
            <AppText variant="caption" tone="muted" mono selectable testID="pair.reason">
              {outcome.reason}
            </AppText>
          ) : null}
          <View style={styles.actions}>
            {outcome.kind === "paired" ? null : (
              <Button
                label={outcome.kind === "cancelled" ? "Pair again" : "Try again"}
                onPress={retry}
                disabled={command.busy !== null}
                testID="pair.retry"
              />
            )}
            <Button
              label={outcome.kind === "paired" ? "Done" : "Dismiss"}
              tone="neutral"
              onPress={() => onDismiss(pairing.request_id)}
              testID="pair.dismiss"
            />
          </View>
        </View>
      </Card>
    );
  }

  const approved = pairing.state === "approved";
  const left = countdown(pairing.expires_ms, now);
  // Fails closed: a malformed code shows an alert and no way to confirm.
  const comparable = comparisonOf(pairing.code) !== null;
  return (
    <Card testID={`pair.active.${pairing.state}`}>
      <View style={styles.body}>
        <AppText variant="headline" weight="bold" accessibilityRole="header">
          {`Pair with ${machine}`}
        </AppText>
        <View style={styles.meta}>
          <AppText variant="footnote" tone="muted">
            {`${phoneName} → ${machine}`}
          </AppText>
          <AppText variant="caption" tone="muted" mono selectable testID="pair.instance">
            {pairing.instance_id}
          </AppText>
        </View>
        <PairingComparison
          code={pairing.code}
          view={view}
          onViewChange={(next) => {
            // The check vouches for one view; switching views asks for it again.
            setView(next);
            setCompared(false);
          }}
          footer={
            <AppText variant="footnote" tone={left ? "muted" : "warn"} testID="pair.countdown">
              {left ? `Expires in ${left}` : "Expiring…"}
            </AppText>
          }
        />
        {approved ? (
          <AppText tone="text2" testID="pair.instructions">
            {view === "emoji"
              ? `${machine} approved this phone. Check that the emoji there match the ones above, in the same order, then confirm.`
              : `${machine} approved this phone. Check that the code there matches the one above, then confirm.`}
          </AppText>
        ) : (
          <>
            <AppText tone="text2" testID="pair.instructions">
              {`On ${machine}, open Noli → Settings → Connection and approve ${phoneName}. Headless servers: run noli-server mesh status, then noli-server mesh approve with this request ID:`}
            </AppText>
            <AppText variant="caption" mono selectable testID="pair.request">
              {pairing.request_id}
            </AppText>
          </>
        )}
        <AppText variant="footnote" tone="warn" testID="pair.authority">
          {`Pairing gives this phone full control of ${machine} as its host account: reading, running agents and terminals that can run code and manage files, and administering it. It isn't a sandbox. Being on the same tailnet grants nothing by itself.`}
        </AppText>
        {comparable ? (
          <ComparedCheck
            checked={compared}
            disabled={!approved}
            view={view}
            onToggle={() => setCompared(!compared)}
          />
        ) : null}
        <View style={styles.actions}>
          {comparable ? (
            <Button
              label="Confirm server"
              disabled={!approved || !compared || command.busy !== null}
              busy={command.busy === "confirm"}
              onPress={() =>
                void command.run("confirm", () => port.pairConfirm(pairing.request_id))
              }
              testID="pair.confirm"
            />
          ) : null}
          <Button
            label="Cancel pairing"
            tone="neutral"
            disabled={command.busy !== null}
            busy={command.busy === "cancel"}
            onPress={() => void command.run("cancel", () => port.pairCancel(pairing.request_id))}
            testID="pair.cancel"
          />
        </View>
      </View>
    </Card>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    body: { gap: SPACE.sm },
    meta: { gap: SPACE.xxs },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
    check: {
      minHeight: TOUCH_TARGET,
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
    },
    box: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 2,
      borderColor: colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    boxOn: { backgroundColor: colors.accent },
    checkLabel: { flex: 1 },
  }),
);
