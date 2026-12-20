import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { NoliMesh, type NodeStatus, type Pairing } from "../../../modules/noli-mesh";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useMeshCommands, useNodeView } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import { NodeSection, ProblemNotice } from "./NodeSection";
import { matchPairingCode, readPairingCode, scanPairTarget } from "./pairing-code";
import { ScanPanel, type ScanState } from "./PairingCodeScanner";
import {
  flowStepOf,
  leftoverOf,
  pairAgainTarget,
  pairingOutcomes,
  pairingOwnership,
  pairingStep,
  requestIdOf,
  sharedPairingOwners,
  type PairingFlowStep,
  type PairingOutcome,
} from "./pairing";
import { ComparePanel, EndedPanel } from "./PairingPanels";

const cancel = (requestId: string) => void NoliMesh.pairCancel(requestId).catch(() => {});

export interface PairingFlowProps {
  /**
   * Called once per pairing, when Mesh Core reports the pairing this flow confirmed complete, after
   * `onStep("done")`. A pairing whose confirm call failed but that completed anyway ends as
   * `ended`, showing it paired, without `onDone`, as the sheet always has.
   */
  readonly onDone: (pairing: Pairing) => void;
  /**
   * Called with each step the flow moves to, the first on mount, so a frame can follow along (see
   * `PairingFlowStep`). With `ended`, `outcome` says how, and a new ending is reported again.
   */
  readonly onStep?: (step: PairingFlowStep, outcome?: PairingOutcome) => void;
  /**
   * Offers "Scan a pairing code" on the machine list: the code a machine shows under Settings ›
   * Environments › Noli Mesh › Pair a phone picks it among those discovered, by instance id.
   */
  readonly scanCodes?: boolean;
  /**
   * Replaces what the ended panel's "Done" does, which is going back to the machine list: called
   * with how the pairing ended, and `back` to go back to the list after all.
   */
  readonly onEndedDone?: (outcome: PairingOutcome, back: () => void) => void;
  /**
   * A paired machine that refused this phone, by instance id: paired again once it is online,
   * once. Its pin is replaced on completion; what this phone keeps of it stays.
   */
  readonly again?: string;
}

/**
 * Pairing a machine (section 7 of .noli-port/PORT-PLAN.md, steps 2 to 6): the node until it is
 * online, then pick a machine, compare emoji, approve on the machine, and confirm. It has no frame
 * of its own: the pairing sheet and the first-run frame each put it in theirs, as a run of
 * sections for a scroll view. Removing it cancels the pairings it left unfinished.
 */
export function PairingFlow({ onDone, onStep, scanCodes, onEndedDone, again }: PairingFlowProps) {
  const gt = useGT();
  const view = useNodeView();
  const commands = useMeshCommands();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string | null>(null);
  // The Pair again target whose own start is used up: a new one, while the sheet is open, starts.
  const [againUsed, setAgainUsed] = useState<string | undefined>(undefined);
  const againStarted = again !== undefined && againUsed === again;
  /** The peer whose pairing is starting, so only its own button says so. */
  const [pairingPeer, setPairingPeer] = useState<string | null>(null);
  /**
   * A pairing this flow started that status has not reported yet: the list waits rather than
   * probe, whose discovery would hold up the comparison about to show.
   */
  const [unreported, setUnreported] = useState<string | null>(null);
  const [ownership] = useState(() => pairingOwnership(cancel));
  // Read from the owners every flow shares: this flow's own (started or taken over) show how they
  // ended, and no flow takes another's as left over.
  useSyncExternalStore(sharedPairingOwners.subscribe, sharedPairingOwners.version);
  const started = ownership.owned();
  const status = view.status;
  const outcomes = pairingOutcomes(status?.pairings ?? [], dismissed);
  const step = pairingStep({ stage: view.stage, outcomes, started, confirmed });
  const doneRequest = step.step === "done" ? step.pairing.request_id : null;
  const reported = flowStepOf(step);
  const ending =
    step.step === "ended" ? `${step.outcome.kind}:${step.outcome.pairing.request_id}` : null;

  // Before onDone: a frame hears "done" first, then the pairing.
  // `ending` names the ending, so a new one is reported though the step is still `ended`.
  const report = useEffectEvent((at: PairingFlowStep, _ending: string | null) => {
    if (onStep === undefined) return;
    if (step.step === "ended") onStep(at, step.outcome);
    else onStep(at);
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- tells the frame each step the flow moves to, so it can follow along
  useEffect(() => {
    report(reported, ending);
  }, [reported, ending]);

  // Once per pairing, even if status drops it and brings it back while the frame stays.
  const finished = useRef<string | null>(null);
  const finish = useEffectEvent(() => {
    if (step.step !== "done" || finished.current === step.pairing.request_id) return;
    finished.current = step.pairing.request_id;
    onDone(step.pairing);
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- tells the frame once Mesh Core reports the confirmed pairing complete
  useEffect(() => {
    if (doneRequest !== null) finish();
  }, [doneRequest]);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- cancels this flow's unfinished pairings when it is removed (close, back, swipe)
  useEffect(() => {
    ownership.enter();
    return () => ownership.leave();
  }, [ownership]);

  const leftover = leftoverOf(step, sharedPairingOwners.all());
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- takes a pairing on screen that this flow did not start as its own, so leaving cancels it
  useEffect(() => {
    if (leftover !== null) ownership.started(leftover);
  }, [leftover, ownership]);

  const dismiss = (requestId: string) =>
    setDismissed((current) => new Set([...current, requestId]));
  /**
   * `starting` runs once the command is under way, before the machine answers; `started` with the
   * pairing's request, or null if there is none (it failed, or the flow went meanwhile).
   */
  const pair = async (
    peerId: string,
    starting?: () => void,
    started?: (requestId: string | null) => void,
  ) => {
    let kept: string | null = null;
    await commands.run("pair", async () => {
      // Any pairing started here, by hand or not, uses up a Pair again's own start.
      setAgainUsed(again);
      setPairingPeer(peerId);
      starting?.();
      const requestId = requestIdOf(
        await NoliMesh.pairStart(peerId).finally(() => setPairingPeer(null)),
      );
      if (requestId !== null && ownership.started(requestId)) {
        kept = requestId;
        setUnreported(requestId);
      }
    });
    started?.(kept);
  };
  const confirm = (requestId: string) => setConfirmed(requestId);

  // A scan replaces the machine list until its code picked a machine, which is then paired.
  const [scanState, setScan] = useState<ScanState>({ kind: "off" });
  // A scanned pairing status reports (on screen to compare, or ended) is the scan's end, for good:
  // ended while rendering, so a dismissed ending or a dropped request never brings it back.
  const scannedRequest = scanState.kind === "pairing" ? scanState.requestId : null;
  const scanReported =
    scannedRequest !== null &&
    outcomes.some((outcome) => outcome.pairing.request_id === scannedRequest);
  if (scanReported) setScan({ kind: "off" });
  const scan: ScanState = scanReported ? { kind: "off" } : scanState;
  if (
    unreported !== null &&
    outcomes.some((outcome) => outcome.pairing.request_id === unreported)
  ) {
    setUnreported(null);
  }
  const discover = () => void commands.run("discover", () => NoliMesh.discover());
  const scanned = (text: string) => {
    const code = readPairingCode(text, Date.now());
    if (code.kind === "refused") {
      setScan({ kind: "refused", problem: code.problem });
      return;
    }
    setScan({ kind: "looking", instanceId: code.instanceId, expiresMs: code.expiresMs });
    discover();
  };
  const match =
    scan.kind === "looking" && status !== null
      ? matchPairingCode(scan.instanceId, status, commands.busy === "discover")
      : null;
  // Only on the machine list: a scan hidden by the node's step or another pairing waits.
  const foundPeer = step.step === "pick" ? scanPairTarget(match, commands.busy !== null) : null;
  // A code stops naming its machine at its expiry, even while it is looked for: "Look again"
  // after that must not pair from it.
  const lookingUntil = scan.kind === "looking" ? scan.expiresMs : null;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- ends a scan at its code's expiry, one timer while a code is looked for
  useEffect(() => {
    if (lookingUntil === null) return;
    const expired = () => setScan({ kind: "refused", problem: "expired" });
    const timer = setTimeout(
      expired,
      Math.max(0, Math.min(lookingUntil - Date.now(), 2 ** 31 - 1)),
    );
    return () => clearTimeout(timer);
  }, [lookingUntil]);
  // The scan becomes its pairing as that starts: its machine must not read as found again and
  // start a second one, and the machine list waits until status reports the pairing.
  const pairScanned = useEffectEvent((peerId: string) => {
    void pair(
      peerId,
      () => setScan({ kind: "pairing", requestId: null }),
      // Only the scan still waiting for this start: Back or a newer scan meanwhile stays.
      (requestId) =>
        setScan((current) =>
          current.kind !== "pairing" || current.requestId !== null
            ? current
            : requestId === null
              ? { kind: "off" }
              : { kind: "pairing", requestId },
        ),
    );
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- pairs the machine a scanned code named once discovery reports it
  useEffect(() => {
    if (foundPeer !== null) pairScanned(foundPeer);
  }, [foundPeer]);

  // Pair again: the machine the row named, once, as soon as it is online and nothing else runs.
  const againPeer =
    step.step === "pick" && status !== null && !againStarted && scan.kind === "off"
      ? pairAgainTarget(again, status, commands.busy !== null)
      : null;
  const pairAgain = useEffectEvent((peerId: string) => {
    void pair(peerId);
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- pairs the machine a Pair again row named once Mesh Core reports it online
  useEffect(() => {
    if (againPeer !== null) pairAgain(againPeer);
  }, [againPeer]);

  return (
    <>
      <ProblemNotice problem={commands.problem} onDismiss={commands.dismiss} />
      {step.step === "node" ? <NodeSection view={view} commands={commands} /> : null}
      {step.step === "pick" && status !== null && scan.kind === "off" && again ? (
        <PairAgainNotice
          again={again}
          status={status}
          started={againStarted}
          busy={commands.busy !== null}
          pairingPeer={pairingPeer}
          onPair={(peerId) => void pair(peerId)}
        />
      ) : null}
      {step.step === "pick" && status !== null && scan.kind === "off" ? (
        <MachinePicker
          status={status}
          commands={commands}
          lookFirst={
            unreported === null && (againStarted || pairAgainTarget(again, status, false) === null)
          }
          onPair={(peerId) => void pair(peerId)}
          onScanCode={scanCodes === true ? () => setScan({ kind: "camera" }) : undefined}
        />
      ) : null}
      {step.step === "pick" && scan.kind === "pairing" ? (
        <View className="items-center gap-4 py-8">
          <AppActivityIndicator />
          <Button
            tone="secondary"
            label={gt`Back to the list`}
            onPress={() => setScan({ kind: "off" })}
          />
        </View>
      ) : null}
      {step.step === "pick" && scan.kind !== "off" && scan.kind !== "pairing" ? (
        <ScanPanel
          state={scan}
          match={match}
          busy={commands.busy !== null}
          onCode={scanned}
          onLookAgain={discover}
          onScanAgain={() => setScan({ kind: "camera" })}
          onClose={() => setScan({ kind: "off" })}
        />
      ) : null}
      {step.step === "compare" ? (
        <ComparePanel
          key={step.pairing.request_id}
          pairing={step.pairing}
          phoneName={status?.name || gt`this device`}
          commands={commands}
          onConfirming={ownership.confirming}
          onConfirmed={confirm}
        />
      ) : null}
      {step.step === "ended" ? (
        <EndedPanel
          outcome={step.outcome}
          commands={commands}
          onAgain={(peerId) => {
            dismiss(step.outcome.pairing.request_id);
            void pair(peerId);
          }}
          onDismiss={(requestId) => {
            if (onEndedDone === undefined) return dismiss(requestId);
            onEndedDone(step.outcome, () => dismiss(requestId));
          }}
        />
      ) : null}
      {step.step === "done" ? (
        <View className="items-center gap-3 py-8">
          <AppActivityIndicator />
          <Text textRole="body" className="text-center text-foreground">
            {gt`Paired with ${{ machine: step.pairing.name }}.`}
          </Text>
        </View>
      ) : null}
    </>
  );
}

/**
 * While a Pair again waits on its machine: says so while it is offline, and offers to pair it by
 * hand once it is online if the flow's own start did not take (a refusal, say).
 */
function PairAgainNotice(props: {
  readonly again: string;
  readonly status: NodeStatus;
  readonly started: boolean;
  readonly busy: boolean;
  /** The peer whose pairing is starting, if one is. */
  readonly pairingPeer: string | null;
  readonly onPair: (peerId: string) => void;
}) {
  const gt = useGT();
  const target = pairAgainTarget(props.again, props.status, false);
  const server = props.status.servers.find((candidate) => candidate.instance_id === props.again);
  const machine =
    server?.name ||
    props.status.peers.find((peer) => peer.instance_id === props.again)?.name ||
    props.again.slice(0, 8);
  if (target === null) {
    return (
      <Text textRole="body" className="text-foreground-muted">
        {server === undefined
          ? gt`${{ machine }} isn't paired with this device any more. It's paired again once it's online.`
          : gt`Waiting for ${{ machine }} to come online.`}
      </Text>
    );
  }
  if (!props.started) return null;
  return (
    <Button
      label={
        props.pairingPeer === target
          ? gt`Pairing ${{ machine }} again…`
          : gt`Pair ${{ machine }} again`
      }
      disabled={props.busy}
      onPress={() => props.onPair(target)}
    />
  );
}
