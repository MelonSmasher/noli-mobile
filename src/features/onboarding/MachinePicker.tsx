import type { PairingHint } from "@melonsmasher/noli-contracts";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, StyleSheet, View } from "react-native";

import type { MachinesSnapshot, NodeStatus } from "../../../modules/noli-runtime";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ConnectionStatusPill } from "../../ui/ConnectionStatusPill";
import { EmptyState } from "../../ui/EmptyState";
import { playHaptic } from "../../ui/haptics";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { useTheme } from "../../ui/theme";
import { useCommand, useNow } from "./hooks";
import { machineList } from "./machines";
import { type HintMatch, hintNotice, matchPairingHint, readPairingCode } from "./pairing-code";
import { PairingCodeScanner } from "./PairingCodeScanner";
import { pairingOutcomes, type PairingOutcome } from "./pairing";
import { PairingPanel } from "./PairingPanel";
import type { MeshPort } from "./port";
import { ProblemNotice } from "./ProblemNotice";

export const EMPTY_DISCOVERY =
  "Start Noli or noli-server on the other machine: a machine can be found only while its Noli app or server is running, and this phone can't start it. Connect it to Tailscale in Noli → Settings → Connection. Then check that your tailnet policy lets this phone reach it on TCP 7443, and, if the machine is shared from another tailnet, that it's visible to this one.";

export interface MachinePickerProps {
  readonly port: MeshPort;
  readonly status: NodeStatus;
  readonly machines: MachinesSnapshot | null;
  /** Show the machines already paired, with their connection (onboarding); Settings lists them itself. */
  readonly showPaired: boolean;
}

/** Plays the pairing haptics once per transition into an ended state. */
function usePairingHaptics(outcomes: readonly PairingOutcome[]) {
  const seen = useRef(new Map<string, PairingOutcome["kind"]>());
  useEffect(() => {
    for (const outcome of outcomes) {
      const id = outcome.pairing.request_id;
      const before = seen.current.get(id);
      seen.current.set(id, outcome.kind);
      if (before !== "active") continue;
      if (outcome.kind === "paired") playHaptic("pairingSucceeded");
      else if (outcome.kind === "expired" || outcome.kind === "failed") playHaptic("pairingFailed");
    }
  }, [outcomes]);
}

/**
 * A scanned or entered pairing code: refused, or a hint, whether discovery
 * has looked for it since, and the pairing requests that already existed
 * then (an earlier failed or expired attempt doesn't use up a new code).
 */
type Scan =
  | { readonly kind: "refused"; readonly title: string; readonly detail: string }
  | {
      readonly kind: "hint";
      readonly hint: PairingHint;
      readonly looked: boolean;
      readonly earlier: readonly string[];
    };

/** Plays and announces a hint's match once each time it changes. */
function useMatchFeedback(hint: PairingHint | null, match: HintMatch | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    const key = hint && match ? `${hint.instance_id}:${hint.expires_ms}:${match.kind}` : null;
    if (key === last.current) return;
    last.current = key;
    if (!match) return;
    if (match.kind === "selected") {
      playHaptic("selection");
      AccessibilityInfo.announceForAccessibility(
        `${match.machine.name} selected. Tap Pair, then compare the emoji on both devices.`,
      );
    } else if (match.kind === "mismatch" || match.kind === "notFound") {
      playHaptic("qrInvalid");
    }
  }, [hint, match]);
}

/**
 * Discovery and pairing: on demand only, paired machines
 * first, then the Noli servers found on the tailnet, each with Pair. Pairing
 * covers one machine; after one completes the rest stay listed to pair in
 * turn, each approved on its own machine. A machine's pairing code
 * (scanned or entered) preselects it by its key: it is
 * listed first and marked, and the user still taps Pair.
 */
export function MachinePicker({ port, status, machines, showPaired }: MachinePickerProps) {
  const { colors } = useTheme();
  const discovery = useCommand();
  const pairing = useCommand();
  const [searched, setSearched] = useState(false);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const list = machineList(status, machines);
  const outcomes = pairingOutcomes(status.pairings, dismissed);
  const active = outcomes.some((outcome) => outcome.kind === "active");
  const now = useNow(active);
  usePairingHaptics(outcomes);
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<Scan | null>(null);

  const discover = (after?: () => void) => {
    void discovery.run("discover", port.discover).then(() => {
      setSearched(true);
      after?.();
    });
  };
  // Opening this list is the user asking to find machines: one bounded probe.
  // It never repeats on its own (no background scanning).
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    discover();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  const searching = discovery.busy === "discover";
  const dismiss = (requestId: string) => setDismissed(new Set([...dismissed, requestId]));
  const nothingFound = searched && !searching && list.discovered.length === 0;

  // Once this phone asks the code's machine to pair, the code has done its job;
  // requests from before the scan don't count.
  const scanned =
    scan?.kind === "hint" &&
    outcomes.some(
      (o) =>
        o.pairing.instance_id === scan.hint.instance_id &&
        !scan.earlier.includes(o.pairing.request_id),
    )
      ? null
      : scan;
  const hint = scanned?.kind === "hint" ? scanned.hint : null;
  const match =
    scanned?.kind === "hint"
      ? matchPairingHint(scanned.hint, list, !scanned.looked || searching)
      : null;
  const selected = match?.kind === "selected" ? match.machine.instanceId : null;
  useMatchFeedback(hint, match);

  // A code for a machine discovery hasn't found is the user asking for it:
  // look once more, after any probe already running (it may have started
  // before that machine's server did).
  const unlooked = scan?.kind === "hint" && !scan.looked ? scan.hint : null;
  const lookedFor = useRef<PairingHint | null>(null);
  useEffect(() => {
    if (unlooked === null || searching || lookedFor.current === unlooked) return;
    lookedFor.current = unlooked;
    discover(() =>
      setScan((current) =>
        current?.kind === "hint" && current.hint === unlooked
          ? { ...current, looked: true }
          : current,
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- discover is this render's; the probe runs once per code
  }, [unlooked, searching]);

  const onCode = (text: string) => {
    setScanning(false);
    const read = readPairingCode(text);
    if (read.kind === "refused") {
      playHaptic("qrInvalid");
      setScan(read);
      return;
    }
    const { hint: next } = read;
    const known = [...list.discovered, ...list.paired].some(
      (m) => m.instanceId === next.instance_id,
    );
    const earlier = outcomes.map((o) => o.pairing.request_id);
    setScan({ kind: "hint", hint: next, looked: known, earlier });
  };
  const notice =
    scanned?.kind === "refused"
      ? { tone: "bad" as const, ...scanned }
      : match
        ? hintNotice(match)
        : null;
  const discovered = selected
    ? [...list.discovered].sort(
        (a, b) => Number(b.instanceId === selected) - Number(a.instanceId === selected),
      )
    : list.discovered;
  return (
    <View style={styles.picker} testID="picker">
      {showPaired && list.paired.length > 0 ? (
        <ListSection title="Paired" testID="picker.paired">
          {list.paired.map((machine) => (
            <ListRow
              key={machine.instanceId}
              label={machine.name}
              description={machine.note ?? undefined}
              accessory={<ConnectionStatusPill status={machine.status} />}
              testID={`picker.paired.${machine.instanceId.slice(0, 12)}`}
            />
          ))}
        </ListSection>
      ) : null}
      {outcomes.map((outcome) => (
        <PairingPanel
          key={outcome.pairing.request_id}
          outcome={outcome}
          phoneName={status.name}
          now={now}
          port={port}
          command={pairing}
          onDismiss={dismiss}
        />
      ))}
      {pairing.problem ? <ProblemNotice problem={pairing.problem} testID="pair.failure" /> : null}
      {notice ? (
        <Notice
          tone={notice.tone}
          title={notice.title}
          detail={notice.detail}
          testID="picker.code"
        />
      ) : null}
      {list.discovered.length > 0 ? (
        <ListSection
          title={list.paired.length > 0 ? "Pair another machine" : "Noli machines on your tailnet"}
          footer="Each machine approves this phone in its own Noli app; pairing one grants nothing on the others."
          testID="picker.discovered"
        >
          {discovered.map((machine) => (
            <ListRow
              key={machine.instanceId}
              label={machine.name}
              description={
                machine.instanceId === selected
                  ? "Picked by the pairing code. Tap Pair, then compare the emoji on both devices."
                  : machine.replaces
                    ? `Same name or tailnet device as the paired ${machine.replaces}, but a different key. Pair it only if Noli was reset or reinstalled there.`
                    : undefined
              }
              accessory={
                <Button
                  label="Pair"
                  disabled={active || pairing.busy !== null}
                  busy={pairing.busy === "pair"}
                  onPress={() => void pairing.run("pair", () => port.pairStart(machine.peerId))}
                  accessibilityLabel={`Pair with ${machine.name}`}
                  testID={`picker.pair.${machine.instanceId.slice(0, 12)}`}
                />
              }
              testID={`picker.peer.${machine.instanceId.slice(0, 12)}${machine.instanceId === selected ? ".selected" : ""}`}
            />
          ))}
        </ListSection>
      ) : null}
      {searching ? (
        <View style={styles.searching} testID="picker.searching">
          <ActivityIndicator color={colors.accent} />
          <AppText tone="muted">Looking for Noli machines on your tailnet…</AppText>
        </View>
      ) : null}
      <ListSection footer="On the machine: Noli → Settings → Noli Mesh → Pair a phone, or noli-server mesh hint. The code only picks the machine; nothing pairs until you tap Pair.">
        <ListRow
          label="Scan a pairing code"
          onPress={() => setScanning(true)}
          testID="picker.scan"
        />
      </ListSection>
      {nothingFound && list.paired.length === 0 ? (
        <EmptyState
          variant="card"
          title="No Noli machines found"
          detail={EMPTY_DISCOVERY}
          action={{ label: "Look again", onPress: () => discover(), testID: "picker.discover" }}
          testID="picker.empty"
        />
      ) : (
        <ListSection
          footer={nothingFound ? `No other machines found. ${EMPTY_DISCOVERY}` : undefined}
        >
          <ListRow
            label="Look for machines again"
            disabled={searching}
            onPress={() => discover()}
            testID="picker.discover"
          />
        </ListSection>
      )}
      {discovery.problem ? (
        <ProblemNotice problem={discovery.problem} testID="picker.failure" />
      ) : null}
      <PairingCodeScanner
        visible={scanning}
        port={port}
        onCode={onCode}
        onClose={() => setScanning(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { gap: SPACE.lg },
  searching: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
});
