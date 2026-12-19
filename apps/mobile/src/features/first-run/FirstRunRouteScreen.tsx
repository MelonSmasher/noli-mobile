import { CommonActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import { environmentCatalog } from "../../connection/catalog";
import { pendingMachinesAtom, turnOnMesh } from "../../connection/mesh/machines";
import { useHardwareBack } from "../../lib/backHandler";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { FirstRunWelcome } from "./FirstRunWelcome";
import {
  FIRST_RUN_STEPS,
  pairedDuringFirstRun,
  railIndex,
  railLit,
  type FirstRunStep,
} from "./firstRunSteps";
import { useNodeView } from "../mesh/hooks";
import { PairingFlow } from "../mesh/PairingFlow";
import type { PairingFlowStep } from "../mesh/pairing";
import { StepRail, useStepLabels } from "./StepRail";

/**
 * The first run (section 7 of .noli-port/PORT-PLAN.md): Welcome, then the pairing flow Settings
 * uses, under the desktop's step rail. It opens over Home on a fresh install and closes onto Chats
 * once the first pairing completes. Back steps out of pairing to Welcome, and "Not now" on Welcome
 * (or Back there) leaves for Home without finishing it, so it opens again next launch.
 */
export function FirstRunRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const save = useAtomCommand(saveMobilePreferences);
  const turnOn = useAtomCommand(turnOnMesh, "mesh turn on");
  const [pairing, setPairing] = useState(false);

  const close = () =>
    navigation.dispatch(
      navigation.canGoBack()
        ? CommonActions.goBack()
        : CommonActions.reset({ index: 0, routes: [{ name: "Home" }] }),
    );
  useHardwareBack(true, () => {
    if (pairing) setPairing(false);
    else close();
    return true;
  });

  // "Get started" is the consent to join: the node starts (section 7, step 2), through the
  // follower and so after the storage gate's wipe, and the Mesh step shows how it goes.
  const start = () => {
    setPairing(true);
    void turnOn(undefined);
  };
  // Written before it navigates: the stored machines can lag a pairing that just completed, and a
  // launch in that window must not open the first run again.
  const finish = async () => {
    await save({ firstRunCompleted: true });
    close();
  };
  const markDone = () => void save({ firstRunCompleted: true });

  return (
    <View collapsable={false} className="flex-1 bg-screen" style={{ paddingTop: insets.top + 16 }}>
      {pairing ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          className="flex-1"
          contentContainerClassName="gap-6 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <FirstRunPairing onFinish={() => void finish()} onPaired={markDone} />
        </ScrollView>
      ) : (
        <View className="flex-1 px-6" style={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}>
          <FirstRunWelcome onStart={start} onLater={close} />
        </View>
      )}
    </View>
  );
}

/**
 * Steps 2 to 6: one PairingFlow, kept mounted from "Join Noli Mesh" on (leaving it cancels a
 * pairing under way), with the rail following only what it reports.
 */
function FirstRunPairing(props: { readonly onFinish: () => void; readonly onPaired: () => void }) {
  const gt = useGT();
  const view = useNodeView();
  const [rail, setRail] = useState(1);
  const [ended, setEnded] = useState(false);
  const [paired, setPaired] = useState(false);
  const pairedSeen = useRef(false);
  // The machine list Settings shows and the servers the node reports paired, so a pairing that
  // completed after Back left its flow counts too.
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const pending = useAtomValue(pendingMachinesAtom);
  const pairedAnyway = pairedDuringFirstRun(
    view.status?.pairings ?? [],
    catalog.entries.size + pending.size + (view.status?.servers.length ?? 0),
  );
  const markPaired = useEffectEvent(() => {
    if (pairedSeen.current) return;
    pairedSeen.current = true;
    setPaired(true);
    props.onPaired();
  });

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- a machine paired however the flow ended finishes the first run too: it is marked done once and offers the way on
  useEffect(() => {
    if (pairedAnyway) markPaired();
  }, [pairedAnyway]);

  return (
    <>
      <StepRail index={paired ? FIRST_RUN_STEPS.length : rail} />
      <StepHeading
        step={paired ? undefined : FIRST_RUN_STEPS[rail]}
        index={rail}
        ended={ended}
        paired={paired}
      />
      <PairingFlow
        onStep={(next: PairingFlowStep) => {
          setEnded(next === "ended");
          setRail((previous) => railIndex(next, previous));
        }}
        onDone={props.onFinish}
      />
      {paired ? (
        <Button label={gt`Continue to Chats`} tone="primary" fullWidth onPress={props.onFinish} />
      ) : null}
    </>
  );
}

function StepHeading(props: {
  readonly step: FirstRunStep | undefined;
  readonly index: number;
  readonly ended: boolean;
  readonly paired: boolean;
}) {
  const gt = useGT();
  const labels = useStepLabels();
  const lit = railLit(props.index).map((index) => index + 1);
  const total = FIRST_RUN_STEPS.length;
  const spoken =
    props.step === undefined
      ? props.paired
        ? gt`Paired. Continue to Chats.`
        : null
      : lit.length > 1
        ? gt`${{ label: labels[props.step] }}, steps ${{ from: lit[0] }} and ${{ to: lit[1] }} of ${{ total }}`
        : gt`${{ label: labels[props.step] }}, step ${{ step: lit[0] }} of ${{ total }}`;
  // The desktop moves focus to each step's heading; a phone's screen reader hears it instead.
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- announces each new step, and the way on once paired, to a screen reader
  useEffect(() => {
    if (spoken !== null) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);
  if (props.step === undefined) return null;
  const detail: Partial<Record<FirstRunStep, string>> = {
    mesh: gt`This phone joins your tailnet, so it can reach the machines where Noli runs.`,
    pick: gt`Choose the machine this phone pairs with.`,
    approve: gt`Approve this phone on the machine, checking its emoji against these.`,
    confirm: gt`Check that the emoji match on both devices, then confirm.`,
  };
  // Once a pairing ended, the panel below says how; the step's own instruction no longer fits.
  const line = props.ended ? undefined : detail[props.step];
  return (
    <View className="gap-2">
      <Text
        accessibilityRole="header"
        accessibilityLabel={spoken ?? undefined}
        className="text-2xl font-noli-bold text-foreground"
      >
        {labels[props.step]}
      </Text>
      {line ? <Text className="text-sm text-foreground-muted">{line}</Text> : null}
    </View>
  );
}
