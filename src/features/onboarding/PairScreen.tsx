import { useNavigation } from "@react-navigation/native";

import { SheetScreen } from "../../ui/Screen";
import { useCommand, useMachineSnapshot, useNodeView } from "./hooks";
import { MachinePicker } from "./MachinePicker";
import { Ipv4Notice } from "./MeshSections";
import { NodePanel } from "./NodePanel";
import { useMeshPort } from "./port";
import { ProblemNotice } from "./ProblemNotice";

/**
 * Pair (sheet): find machines on the tailnet and pair one. Until the node is
 * online it shows the stage in the way (sign-in, approval, network).
 */
export function PairScreen() {
  const navigation = useNavigation();
  const port = useMeshPort();
  const { snapshot, stage, retryStart } = useNodeView(port);
  const machines = useMachineSnapshot(port);
  const command = useCommand();
  const status = snapshot?.status;
  return (
    <SheetScreen title="Pair a machine" onClose={() => navigation.goBack()} testID="pair.sheet">
      {stage.kind === "online" && status ? (
        <>
          <Ipv4Notice warning={stage.warning} />
          <MachinePicker port={port} status={status} machines={machines} showPaired={false} />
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
      {command.problem ? <ProblemNotice problem={command.problem} testID="pair.problem" /> : null}
    </SheetScreen>
  );
}
