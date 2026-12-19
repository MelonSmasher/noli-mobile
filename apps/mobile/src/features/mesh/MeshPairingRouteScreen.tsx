import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NoliMesh } from "../../../modules/noli-mesh";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useMeshCommands, useNodeView } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import { NodeSection, ProblemNotice } from "./NodeSection";
import { pairingOutcomes, pairingStep, requestIdOf } from "./pairing";
import { ComparePanel, EndedPanel } from "./PairingPanels";

const cancel = (requestId: string) => void NoliMesh.pairCancel(requestId).catch(() => {});

/**
 * Pairing a machine (section 7 of .noli-port/PORT-PLAN.md, steps 2 to 6, without the first-run
 * frame): the node until it is online, then pick a machine, compare emoji, approve on the
 * machine, and confirm. It closes back to where it was opened once the pairing completes.
 */
export function MeshPairingRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const view = useNodeView();
  const commands = useMeshCommands();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [started, setStarted] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const status = view.status;
  const outcomes = pairingOutcomes(status?.pairings ?? [], dismissed);
  const step = pairingStep({ stage: view.stage, outcomes, started, confirmed });
  const done = step.step === "done";

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- leaves the route once Mesh Core reports the confirmed pairing complete
  useEffect(() => {
    if (done && navigation.canGoBack()) navigation.goBack();
  }, [done, navigation]);

  // The pairings this route started, and whether it is gone: a pairing left open would hold its
  // machine's approval prompt until it expires, however the route was left.
  const owned = useRef({
    requests: new Set<string>(),
    confirmed: null as string | null,
    gone: false,
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- cancels this route's unfinished pairings when it is removed (close, back, swipe)
  useEffect(() => {
    const mine = owned.current;
    return () => {
      mine.gone = true;
      for (const requestId of mine.requests) {
        if (requestId !== mine.confirmed) cancel(requestId);
      }
    };
  }, []);

  const dismiss = (requestId: string) => setDismissed(new Set([...dismissed, requestId]));
  const pair = (peerId: string) =>
    void commands.run("pair", async () => {
      const requestId = requestIdOf(await NoliMesh.pairStart(peerId));
      if (requestId === null) return;
      // Started after the route went: nobody is left to compare it.
      if (owned.current.gone) return cancel(requestId);
      owned.current.requests.add(requestId);
      setStarted((current) => new Set([...current, requestId]));
    });
  const confirm = (requestId: string) => setConfirmed(requestId);
  // Marked before the confirm is sent: leaving while it is out must not cancel it. A confirm
  // that failed is unmarked, and cancelled if the route has gone meanwhile.
  const confirming = (requestId: string, sent: boolean) => {
    if (sent) {
      owned.current.confirmed = requestId;
      return;
    }
    if (owned.current.confirmed === requestId) owned.current.confirmed = null;
    if (owned.current.gone) cancel(requestId);
  };
  const close = () => navigation.goBack();

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Pair a machine`}
        onClose={close}
        closeAccessibilityLabel={gt`Close pairing`}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <ProblemNotice problem={commands.problem} onDismiss={commands.dismiss} />
        {step.step === "node" ? <NodeSection view={view} commands={commands} /> : null}
        {step.step === "pick" && status !== null ? (
          <MachinePicker status={status} commands={commands} onPair={pair} />
        ) : null}
        {step.step === "compare" ? (
          <ComparePanel
            key={step.pairing.request_id}
            pairing={step.pairing}
            phoneName={status?.name || gt`this phone`}
            commands={commands}
            onConfirming={confirming}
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
            onDismiss={dismiss}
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
      </ScrollView>
    </View>
  );
}
