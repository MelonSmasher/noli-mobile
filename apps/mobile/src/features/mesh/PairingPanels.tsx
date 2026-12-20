import { comparisonEmoji, type ComparisonEmoji } from "@noli/shared/meshComparison";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { NoliMesh, type Pairing } from "../../../modules/noli-mesh";
import { confirmMeshPairing } from "../../connection/mesh/machines";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { type MeshCommands, settled, useNow } from "./hooks";
import { countdown, type PairingOutcome } from "./pairing";

/** The 11 emoji in rows, each named, so they still compare without a colour emoji font. */
function EmojiGrid(props: { readonly emoji: ReadonlyArray<ComparisonEmoji> }) {
  const gt = useGT();
  const names = props.emoji.map((item) => item.name).join(", ");
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={gt`Comparison emoji, in order: ${{ names }}`}
      className="flex-row flex-wrap justify-center gap-y-3"
    >
      {props.emoji.map((item, position) => (
        // Each as wide as its name, at least a sixth of the row: whatever the text size, the app's
        // or the system's, a name is never broken mid-word, and a row holds fewer as text grows.
        <View
          // oxlint-disable-next-line react/no-array-index-key -- the 11 emoji are a fixed sequence, and one may repeat
          key={position}
          className="items-center gap-1 px-1"
          style={{ minWidth: "16.66%", maxWidth: "100%" }}
        >
          <Text
            textRole="display"
            maxFontSizeMultiplier={1.3}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {item.emoji}
          </Text>
          <Text textRole="caption" className="text-center text-foreground-muted">
            {item.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * One pairing from the comparison to the confirm (section 7 of .noli-port/PORT-PLAN.md, steps 4 to
 * 6). The machine's owner approves on the machine; then this phone compares too and confirms.
 * Nothing is granted until Mesh Core reports it complete.
 */
export function ComparePanel(props: {
  readonly pairing: Pairing;
  readonly phoneName: string;
  readonly commands: MeshCommands;
  /** Called as the confirm is sent, before Mesh Core answers, and again if it fails. */
  readonly onConfirming: (requestId: string, sent: boolean) => void;
  readonly onConfirmed: (requestId: string) => void;
}) {
  const gt = useGT();
  const { pairing, commands } = props;
  const confirmPairing = useAtomCommand(confirmMeshPairing, "mesh pairing confirm");
  const [compared, setCompared] = useState(false);
  const [confirmedHere, setConfirmedHere] = useState(false);
  const now = useNow();
  const machine = pairing.name;
  const emoji = comparisonEmoji(pairing.code);
  const approved = pairing.state === "approved";
  const left = countdown(pairing.expires_ms, now);
  const busy = commands.busy !== null;
  // A command line, the same in every language.
  const approveCommand = ["noli", "mesh", "approve", pairing.request_id].join(" ");

  return (
    <View className="gap-5">
      <View className="gap-1 px-1">
        <Text
          textRole="title"
          className="font-noli-bold text-foreground"
          accessibilityRole="header"
        >
          {gt`Pair with ${{ machine }}`}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`${{ phone: props.phoneName }} → ${{ machine }}`}
        </Text>
      </View>
      {emoji === null ? (
        <Notice
          tone="danger"
          message={gt`This pairing can't be compared: its comparison code is malformed. Cancel it and pair again.`}
        />
      ) : (
        <View className="gap-3 rounded-xl bg-grouped-card px-3 py-4">
          <EmojiGrid emoji={emoji} />
          <Text
            textRole="footnote"
            className={
              left ? "text-center text-foreground-muted" : "text-center text-warning-foreground"
            }
          >
            {left ? gt`Expires in ${{ left }}` : gt`Expiring…`}
          </Text>
        </View>
      )}
      {approved ? (
        <Text textRole="body" className="px-1 text-foreground">
          {gt`${{ machine }} approved this device. Check that the emoji there match these, in the same order, then confirm.`}
        </Text>
      ) : (
        <View className="gap-2 px-1">
          <Text textRole="body" className="text-foreground">
            {gt`On ${{ machine }}, open Noli › Settings › Environments › Noli Mesh and approve ${{ phone: props.phoneName }}. It asks whether this device gets Full control or Chat only.`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`On a machine without the app, run this, with --chat-only for chat-only access:`}
          </Text>
          <Text selectable textRole="caption" className="font-mono text-foreground">
            {approveCommand}
          </Text>
        </View>
      )}
      {emoji !== null ? (
        <ListSection>
          <ListToggleRow
            label={gt`I compared the emoji on both devices and they match, in the same order.`}
            disabled={!approved}
            value={compared}
            onValueChange={setCompared}
          />
        </ListSection>
      ) : null}
      <View className="flex-row flex-wrap gap-3">
        {emoji !== null ? (
          <Button
            tone="primary"
            label={gt`Confirm`}
            // Not once it has expired, nor again once confirmed: Mesh Core would refuse it.
            disabled={!approved || !compared || busy || left === null || confirmedHere}
            loading={commands.busy === "confirm"}
            onPress={() =>
              void commands
                .run("confirm", () => {
                  props.onConfirming(pairing.request_id, true);
                  // Through the follower, which holds it while a state-reset acknowledgement deletes.
                  return settled(confirmPairing(pairing.request_id));
                })
                .then((ok) => {
                  if (!ok) return props.onConfirming(pairing.request_id, false);
                  setConfirmedHere(true);
                  props.onConfirmed(pairing.request_id);
                })
            }
          />
        ) : null}
        <Button
          label={gt`Cancel pairing`}
          disabled={busy}
          loading={commands.busy === "cancel"}
          onPress={() => void commands.run("cancel", () => NoliMesh.pairCancel(pairing.request_id))}
        />
      </View>
    </View>
  );
}

/** How a pairing this flow started ended, with the way back to the list or to try again. */
export function EndedPanel(props: {
  readonly outcome: PairingOutcome;
  readonly commands: MeshCommands;
  readonly onAgain: (peerId: string) => void;
  readonly onDismiss: (requestId: string) => void;
}) {
  const gt = useGT();
  const { outcome, commands } = props;
  const machine = outcome.pairing.name;
  const copy = {
    active: null,
    paired: {
      title: gt`Paired with ${{ machine }}`,
      detail: gt`Its threads show once it connects.`,
    },
    expired: {
      title: gt`Pairing expired`,
      detail: gt`The 2-minute window ended before pairing finished. Nothing was granted on ${{ machine }}.`,
    },
    failed: {
      title: gt`Pairing didn't finish`,
      detail: gt`${{ machine }} rejected it, or the connection closed first. Nothing was granted. If the emoji didn't match, don't try again: check that you picked the right machine.`,
    },
    cancelled: {
      title: gt`Pairing cancelled`,
      detail: gt`You cancelled it on this device. Nothing was granted.`,
    },
  }[outcome.kind];
  if (copy === null) return null;
  return (
    <View className="gap-4">
      <View className="gap-2 px-1">
        <Text
          textRole="title"
          className="font-noli-bold text-foreground"
          accessibilityRole="header"
        >
          {copy.title}
        </Text>
        <Text textRole="body" className="text-foreground">
          {copy.detail}
        </Text>
        {outcome.kind === "failed" && outcome.reason ? (
          <Text selectable textRole="caption" className="font-mono text-foreground-muted">
            {outcome.reason}
          </Text>
        ) : null}
      </View>
      <View className="flex-row flex-wrap gap-3">
        {outcome.kind === "paired" ? null : (
          <Button
            tone="primary"
            label={outcome.kind === "cancelled" ? gt`Pair again` : gt`Try again`}
            disabled={commands.busy !== null}
            loading={commands.busy === "pair"}
            onPress={() => props.onAgain(outcome.pairing.peer_id)}
          />
        )}
        <Button label={gt`Done`} onPress={() => props.onDismiss(outcome.pairing.request_id)} />
      </View>
    </View>
  );
}
