import { StackActions, useNavigation } from "@react-navigation/native";
import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { SheetScreen } from "../../ui/Screen";
import { useCommand, useMachineSnapshot, useNodeView } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import { Ipv4Notice, StateResetNotice } from "./MeshSections";
import { NodePanel } from "./NodePanel";
import { useMeshPort } from "./port";
import { ProblemNotice } from "./ProblemNotice";
import type { NodeStage } from "./stage";

/** The first-run steps, ticked off as the runtime reports them done. */
function Steps({ stage, joined, paired }: { stage: NodeStage; joined: boolean; paired: boolean }) {
  const steps = [
    {
      label: "Join Noli Mesh",
      description: "This phone gets its own Noli Mesh node; no VPN profile or system Tailscale.",
      done: joined,
    },
    {
      label: "Sign in to Tailscale",
      description:
        "In the browser. If your tailnet requires it, an admin then approves this phone in the Tailscale admin console.",
      done: stage.kind === "approval" || stage.kind === "online",
    },
    {
      label: "Pair a machine",
      description: "Pick a machine running Noli and check that the emoji on both screens match.",
      done: paired,
    },
    {
      label: "Approve on the machine",
      description:
        "In that machine's Noli app (Settings → Connection), or with noli-server mesh approve. Each machine approves separately.",
      done: paired,
    },
  ];
  return (
    <ListSection title="Getting set up" testID="onboarding.steps">
      {steps.map((step, index) => (
        <ListRow
          key={step.label}
          label={`${index + 1}. ${step.label}`}
          description={step.description}
          detail={step.done ? "Done" : undefined}
          testID={`onboarding.step.${index + 1}${step.done ? ".done" : ""}`}
        />
      ))}
    </ListSection>
  );
}

/**
 * First run (full-screen modal): join Noli Mesh, sign in to Tailscale in the
 * system browser, wait for tailnet approval if the tailnet requires it,
 * discover machines, pair each with a compared code approved on that machine,
 * then go to the inbox. Every step follows the runtime's own status, so
 * leaving for the browser and coming back (however long it took) picks up
 * wherever sign-in got to.
 */
export function OnboardingScreen() {
  const navigation = useNavigation();
  const port = useMeshPort();
  const { snapshot, stage, retryStart } = useNodeView(port);
  const machines = useMachineSnapshot(port);
  const command = useCommand();
  const status = snapshot?.status;
  const paired = (status?.servers.length ?? 0) > 0;
  return (
    <SheetScreen
      title="Welcome to Noli"
      onClose={() => navigation.goBack()}
      presentation="fullScreen"
      testID="onboarding.screen"
    >
      <AppText tone="text2">
        Noli on your phone controls the machines that run Noli. It never runs agents itself, and
        nothing on this phone accepts incoming connections.
      </AppText>
      {status ? <StateResetNotice port={port} status={status} command={command} /> : null}
      <Steps stage={stage} joined={status?.enabled === true} paired={paired} />
      {stage.kind === "online" && status ? (
        <>
          <Ipv4Notice warning={stage.warning} />
          <MachinePicker port={port} status={status} machines={machines} showPaired />
          {paired ? (
            <View style={styles.done}>
              <Button
                label="Go to inbox"
                onPress={() => navigation.dispatch(StackActions.popTo("Home"))}
                testID="onboarding.done"
              />
              <AppText variant="footnote" tone="muted">
                You can pair more machines later in Settings → Machines & Noli Mesh.
              </AppText>
            </View>
          ) : null}
        </>
      ) : (
        <NodePanel
          stage={stage}
          phoneName={status?.name ?? null}
          port={port}
          command={command}
          retryStart={retryStart}
        />
      )}
      {command.problem ? (
        <ProblemNotice problem={command.problem} testID="onboarding.failure" />
      ) : null}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  done: { gap: SPACE.sm, alignItems: "flex-start" },
});
