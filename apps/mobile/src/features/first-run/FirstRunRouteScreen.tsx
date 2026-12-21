import { CommonActions, useNavigation, useRoute } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import { environmentCatalog } from "../../connection/catalog";
import {
  pendingMachinesAtom,
  storedMachinesAtom,
  turnOnMesh,
} from "../../connection/mesh/machines";
import { useHardwareBack } from "../../lib/backHandler";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { FirstRunWelcome } from "./FirstRunWelcome";
import {
  endedDoneGoes,
  FIRST_RUN_STEPS,
  pairedDuringFirstRun,
  railIndex,
  pairedMachineCount,
  railLit,
  type FirstRunStep,
} from "./firstRunSteps";
import { useMeshStatus } from "../../../modules/noli-mesh";
import { meshMachines } from "../mesh/machine-list";
import { PairingFlow } from "../mesh/PairingFlow";
import type { PairingFlowStep, PairingOutcome } from "../mesh/pairing";
import { StepRail, useStepLabels } from "./StepRail";

/**
 * The first run (section 7 of .noli-port/PORT-PLAN.md): Welcome, then the pairing flow Settings
 * uses, under the desktop's step rail. It opens over Home on a fresh install and closes onto Chats
 * once the first pairing completes. Back steps out of pairing to Welcome, and "Not now" on Welcome
 * (or Back there) leaves for Home without finishing it, so it opens again next launch.
 */
export function FirstRunRouteScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const save = useAtomCommand(saveMobilePreferences);
  const turnOn = useAtomCommand(turnOnMesh, "mesh turn on");
  const [pairing, setPairing] = useState(false);
  const [rail, setRail] = useState(1);
  const gt = useGT();
  // Watched for the whole first run, not only while pairing: a confirm sent before Back left the
  // flow can complete while Welcome shows. The first run opens with no machine paired, so any
  // that shows up paired is this run's.
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const pending = useAtomValue(pendingMachinesAtom);
  const stored = useAtomValue(storedMachinesAtom);
  const [paired, setPaired] = useState(false);
  const pairedSeen = useRef(false);

  // Pops this route itself, whatever a link or notification put over it meanwhile.
  const close = () =>
    navigation.dispatch(
      navigation.canGoBack()
        ? { ...CommonActions.goBack(), source: route.key, target: navigation.getState()?.key }
        : CommonActions.reset({ index: 0, routes: [{ name: "Home" }] }),
    );
  // "Get started" is the consent to join: the node starts (section 7, step 2), through the
  // follower and so after the storage gate's wipe, and the Mesh step shows how it goes.
  const start = () => {
    setPairing(true);
    void turnOn(undefined);
  };
  const back = () => {
    setPairing(false);
    setRail(1);
    announce(gt`Welcome`);
  };
  // Written before it navigates: the stored machines can lag a pairing that just completed, and a
  // launch in that window must not open the first run again.
  // One write: a run marked done when its machine showed up reuses that save.
  const completion = useRef<Promise<unknown> | null>(null);
  const markDone = () => {
    if (completion.current === null) completion.current = save({ firstRunCompleted: true });
    return completion.current;
  };
  // onDone, Continue to Chats and Back can all finish at once; only the first closes.
  const closing = useRef(false);
  const finish = async () => {
    if (closing.current) return;
    closing.current = true;
    await markDone();
    close();
  };
  useHardwareBack(true, () => {
    // Once paired the run is done, so Back goes on to Chats rather than back to Welcome.
    if (paired) void finish();
    else if (pairing) back();
    else close();
    return true;
  });
  const markPaired = useEffectEvent(() => {
    if (pairedSeen.current) return;
    pairedSeen.current = true;
    setPaired(true);
    void markDone();
    // In pairing the step heading says so; on Welcome only the button would change.
    if (!pairing) announce(gt`Paired. Continue to Chats.`);
  });
  // Read without opening the node: on Welcome, Get started is still the consent to join.
  const status = useMeshStatus()?.status ?? null;
  // The node's status, which the pairing flow reads too, so a pairing that ended paired counts here
  // in the same render the flow shows it.
  const pairedAnyway = pairedDuringFirstRun(
    status?.pairings ?? [],
    pairedMachineCount(
      meshMachines({ status, entries: catalog.entries, stored, pending }).machines,
      status?.servers.length ?? 0,
    ),
  );
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- a machine paired however the flow ended finishes the first run: it is marked done once and offers the way on
  useEffect(() => {
    if (pairedAnyway) markPaired();
  }, [pairedAnyway]);

  return (
    <View collapsable={false} className="flex-1 bg-screen" style={{ paddingTop: insets.top + 16 }}>
      {pairing ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          className="flex-1"
          contentContainerClassName="w-full max-w-[560px] gap-6 self-center px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <View className="flex-row items-center gap-2">
            {/* iOS has no Back gesture here; this is its way back to Welcome until it's paired. */}
            {paired ? null : (
              <IconButton
                icon="chevron.left"
                accessibilityLabel={gt`Back to Welcome`}
                onPress={back}
              />
            )}
            <View className="flex-1">
              <StepRail index={paired ? FIRST_RUN_STEPS.length : rail} />
            </View>
          </View>
          <FirstRunPairing
            rail={rail}
            onRail={setRail}
            paired={paired}
            onFinish={() => void finish()}
          />
        </ScrollView>
      ) : (
        <View className="flex-1 px-6" style={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}>
          <FirstRunWelcome
            onStart={paired ? () => void finish() : start}
            startLabel={paired ? gt`Continue to Chats` : undefined}
            onLater={close}
          />
        </View>
      )}
    </View>
  );
}

/**
 * Steps 2 to 6: one PairingFlow, kept mounted from "Join Noli Mesh" on (leaving it cancels a
 * pairing under way), with the rail following only what it reports.
 */
function FirstRunPairing(props: {
  readonly rail: number;
  readonly onRail: (update: (previous: number) => number) => void;
  readonly paired: boolean;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const [ended, setEnded] = useState<PairingOutcome | null>(null);
  const endedPaired = ended?.kind === "paired";

  return (
    <>
      <StepHeading
        step={props.paired ? undefined : FIRST_RUN_STEPS[props.rail]}
        index={props.rail}
        ended={ended !== null}
        paired={props.paired}
        endedPaired={endedPaired}
      />
      <PairingFlow
        scanCodes
        onStep={(next: PairingFlowStep, outcome?: PairingOutcome) => {
          const nextEnded = next === "ended" ? (outcome ?? null) : null;
          setEnded(nextEnded);
          props.onRail((previous) => railIndex(next, previous));
        }}
        onDone={props.onFinish}
        // The ended panel's Done goes on to Chats once paired, and back to the machine list
        // otherwise, as it does in the sheet.
        onEndedDone={(outcome, back) =>
          endedDoneGoes(outcome) === "chats" ? props.onFinish() : back()
        }
      />
      {/* The paired panel's own Done finishes; this is the way on when the flow shows none. */}
      {props.paired && !endedPaired ? (
        <Button label={gt`Continue to Chats`} tone="primary" fullWidth onPress={props.onFinish} />
      ) : null}
    </>
  );
}

/** Says something to a screen reader, queued on iOS so a screen change doesn't drop it. */
function announce(text: string) {
  if (Platform.OS === "ios") {
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
  } else {
    AccessibilityInfo.announceForAccessibility(text);
  }
}

function StepHeading(props: {
  readonly step: FirstRunStep | undefined;
  readonly index: number;
  readonly ended: boolean;
  readonly paired: boolean;
  /** The flow's own paired panel is showing, with its heading and its Done. */
  readonly endedPaired?: boolean;
}) {
  const gt = useGT();
  const labels = useStepLabels();
  const lit = railLit(props.index).map((index) => index + 1);
  const total = FIRST_RUN_STEPS.length;
  const spoken =
    props.step === undefined
      ? props.paired
        ? props.endedPaired
          ? gt`Paired. Done goes on to Chats.`
          : gt`Paired. Continue to Chats.`
        : null
      : lit.length > 1
        ? gt`${{ label: labels[props.step] }}, steps ${{ from: lit[0] }} and ${{ to: lit[1] }} of ${{ total }}`
        : gt`${{ label: labels[props.step] }}, step ${{ step: lit[0] }} of ${{ total }}`;
  // The desktop moves focus to each step's heading; a phone's screen reader hears it instead.
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- announces each new step, and the way on once paired, to a screen reader
  useEffect(() => {
    if (spoken !== null) announce(spoken);
  }, [spoken]);
  if (props.step === undefined) {
    // The paired panel below has its own heading; this one would only repeat it.
    return props.paired && !props.endedPaired ? (
      <Text
        accessibilityRole="header"
        accessibilityLabel={spoken ?? undefined}
        className="text-2xl font-noli-semibold text-foreground"
      >
        {gt`Paired`}
      </Text>
    ) : null;
  }
  const detail: Partial<Record<FirstRunStep, string>> = {
    mesh: gt`This device joins your tailnet, so it can reach the machines where Noli runs.`,
    pick: gt`Choose the machine this device pairs with.`,
    approve: gt`Approve this device on the machine, checking its emoji against these.`,
    confirm: gt`Check that the emoji match on both devices, then confirm.`,
  };
  // Once a pairing ended, the panel below says how; the step's own instruction no longer fits.
  const line = props.ended ? undefined : detail[props.step];
  return (
    <View className="gap-2">
      <Text
        accessibilityRole="header"
        accessibilityLabel={spoken ?? undefined}
        className="text-2xl font-noli-semibold text-foreground"
      >
        {labels[props.step]}
      </Text>
      {line ? <Text className="text-sm text-foreground-muted">{line}</Text> : null}
    </View>
  );
}
