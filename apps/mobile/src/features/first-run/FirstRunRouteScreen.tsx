import { CommonActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { BackHandler, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { turnOnMesh } from "../../connection/mesh/machines";
import { useHardwareBack } from "../../lib/backHandler";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { FirstRunWelcome } from "./FirstRunWelcome";
import { FIRST_RUN_STEPS, railIndex, type FirstRunStep } from "./firstRunSteps";
import { PairingFlow } from "../mesh/PairingFlow";
import type { PairingFlowStep } from "../mesh/pairing";
import { StepRail, useStepLabels } from "./StepRail";

/**
 * The first run (section 7 of .noli-port/PORT-PLAN.md): Welcome, then the pairing flow Settings
 * uses, under the desktop's step rail. It opens over Home on a fresh install and closes onto Chats
 * once the first pairing completes; until then Back steps out of pairing, then leaves the app.
 */
export function FirstRunRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const save = useAtomCommand(saveMobilePreferences);
  const turnOn = useAtomCommand(turnOnMesh, "mesh turn on");
  const [pairing, setPairing] = useState(false);
  const [rail, setRail] = useState(0);

  useHardwareBack(true, () => {
    if (pairing) {
      setPairing(false);
      setRail(0);
    } else {
      BackHandler.exitApp();
    }
    return true;
  });

  // "Get started" is the consent to join: the node starts (section 7, step 2), through the
  // follower and so after the storage gate's wipe, and the Mesh step shows how it goes.
  const start = () => {
    setPairing(true);
    setRail(1);
    void turnOn(undefined);
  };
  // Written before it navigates: the stored machines can lag a pairing that just completed, and a
  // launch in that window must not open the first run again.
  const finish = async () => {
    await save({ firstRunCompleted: true });
    navigation.dispatch(
      navigation.canGoBack()
        ? CommonActions.goBack()
        : CommonActions.reset({ index: 0, routes: [{ name: "Home" }] }),
    );
  };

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
          <StepRail index={rail} />
          <StepHeading step={FIRST_RUN_STEPS[Math.min(rail, FIRST_RUN_STEPS.length - 1)]} />
          <PairingFlow
            onStep={(step: PairingFlowStep) => setRail((previous) => railIndex(step, previous))}
            onDone={() => void finish()}
          />
        </ScrollView>
      ) : (
        <View className="flex-1 px-6" style={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}>
          <FirstRunWelcome onStart={start} />
        </View>
      )}
    </View>
  );
}

function StepHeading(props: { readonly step: FirstRunStep | undefined }) {
  const gt = useGT();
  const labels = useStepLabels();
  if (props.step === undefined) return null;
  const detail: Partial<Record<FirstRunStep, string>> = {
    mesh: gt`This phone joins your tailnet, so it can reach the machines where Noli runs.`,
    pick: gt`Choose the machine this phone pairs with.`,
    approve: gt`Approve this phone on the machine, checking its emoji against these.`,
    confirm: gt`Check that the emoji match on both devices, then confirm.`,
  };
  return (
    <View className="gap-2">
      <Text accessibilityRole="header" className="text-2xl font-noli-bold text-foreground">
        {labels[props.step]}
      </Text>
      {detail[props.step] ? (
        <Text className="text-sm text-foreground-muted">{detail[props.step]}</Text>
      ) : null}
    </View>
  );
}
