import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { NoliMesh, type Pairing } from "../../../modules/noli-mesh";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useMeshCommands, useNodeView } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import { NodeSection, ProblemNotice } from "./NodeSection";
import {
  flowStepOf,
  leftoverOf,
  pairingOutcomes,
  pairingOwnership,
  pairingStep,
  requestIdOf,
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
   * Scanning a machine's pairing code. The machine list offers "Scan a pairing code" only when
   * this is set.
   */
  readonly onScanCode?: () => void;
  /**
   * Replaces what the ended panel's "Done" does, which is going back to the machine list: called
   * with how the pairing ended, and `back` to go back to the list after all.
   */
  readonly onEndedDone?: (outcome: PairingOutcome, back: () => void) => void;
}

/**
 * Pairing a machine (section 7 of .noli-port/PORT-PLAN.md, steps 2 to 6): the node until it is
 * online, then pick a machine, compare emoji, approve on the machine, and confirm. It has no frame
 * of its own: the pairing sheet and the first-run frame each put it in theirs, as a run of
 * sections for a scroll view. Removing it cancels the pairings it left unfinished.
 */
export function PairingFlow({ onDone, onStep, onScanCode, onEndedDone }: PairingFlowProps) {
  const gt = useGT();
  const view = useNodeView();
  const commands = useMeshCommands();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [started, setStarted] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [ownership] = useState(() => pairingOwnership(cancel));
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

  const leftover = leftoverOf(step, started);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- takes a pairing on screen that this flow did not start as its own, so leaving cancels it
  useEffect(() => {
    if (leftover !== null) ownership.started(leftover);
  }, [leftover, ownership]);

  const dismiss = (requestId: string) =>
    setDismissed((current) => new Set([...current, requestId]));
  const pair = (peerId: string) =>
    void commands.run("pair", async () => {
      const requestId = requestIdOf(await NoliMesh.pairStart(peerId));
      if (requestId === null || !ownership.started(requestId)) return;
      setStarted((current) => new Set([...current, requestId]));
    });
  const confirm = (requestId: string) => setConfirmed(requestId);

  return (
    <>
      <ProblemNotice problem={commands.problem} onDismiss={commands.dismiss} />
      {step.step === "node" ? <NodeSection view={view} commands={commands} /> : null}
      {step.step === "pick" && status !== null ? (
        <MachinePicker status={status} commands={commands} onPair={pair} onScanCode={onScanCode} />
      ) : null}
      {step.step === "compare" ? (
        <ComparePanel
          key={step.pairing.request_id}
          pairing={step.pairing}
          phoneName={status?.name || gt`this phone`}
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
            pair(peerId);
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
