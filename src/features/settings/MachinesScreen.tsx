import { useNavigation } from "@react-navigation/native";

import type { MachinesSnapshot, NodeStatus } from "../../../modules/noli-runtime";
import { useServerInfo } from "../../data";
import { CONNECTION_VOCABULARY } from "../../ui/ConnectionStatusPill";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import {
  Ipv4Notice,
  MeshNodeSection,
  MeshRuntimeSection,
  PairingSection,
  RecoveryOutcomeSection,
  RecoverySection,
  StateResetNotice,
  useMeshPort,
  useRecoveryActions,
} from "../onboarding";
import { useCommand, useMachineSnapshot, useNodeView, useNow } from "../onboarding/hooks";
import { useLocalData } from "../onboarding/local-data";
import { machineList, type PairedMachine } from "../onboarding/machines";
import { NodePanel } from "../onboarding/NodePanel";
import { useMachineLog } from "./ConnectionLogProvider";
import { machineView, REACHABILITY_NOTE } from "./machine-view";
import { MachineStatusMark } from "./MachineStatusMark";

/** Settings → Machines & Noli Mesh: this phone's node, its machines, pairing and recovery. */
export function MachinesScreen() {
  const navigation = useNavigation();
  const port = useMeshPort();
  const data = useLocalData();
  const { snapshot, stage, retryStart } = useNodeView(port);
  const machines = useMachineSnapshot(port);
  const command = useCommand();
  const recovery = useRecoveryActions(port, data);
  const status = snapshot?.status;
  return (
    <Screen testID="machines.screen">
      <MeshNodeSection port={port} snapshot={snapshot} stage={stage} command={command} />
      {stage.kind === "startFailed" ? (
        <NodePanel
          stage={stage}
          phoneName={null}
          port={port}
          command={command}
          retryStart={retryStart}
        />
      ) : null}
      {status ? <StateResetNotice port={port} status={status} command={command} /> : null}
      {stage.kind === "online" ? <Ipv4Notice warning={stage.warning} /> : null}
      <RecoveryOutcomeSection recovery={recovery} />
      {status && status.servers.length > 0 ? (
        <PairedMachines status={status} machines={machines} />
      ) : (
        <EmptyState
          variant="card"
          title="No machines paired"
          detail="Machines you pair appear here with their connection state."
          action={{
            label: "Pair a machine",
            onPress: () => navigation.navigate("Pair"),
            testID: "machines.pair",
          }}
          testID="machines.empty"
        />
      )}
      <PairingSection port={port} status={status} machines={machines} />
      <RecoverySection status={status} recovery={recovery} />
      <MeshRuntimeSection snapshot={snapshot} />
    </Screen>
  );
}

/** The paired machines, by name; each opens its own page. Names only label: rows key on the machine's ID. */
function PairedMachines({
  status,
  machines,
}: {
  readonly status: NodeStatus;
  readonly machines: MachinesSnapshot | null;
}) {
  const { paired } = machineList(status, machines);
  const names = new Map<string, number>();
  for (const machine of paired) names.set(machine.name, (names.get(machine.name) ?? 0) + 1);
  return (
    <ListSection title="Paired machines" footer={REACHABILITY_NOTE} testID="machines.paired">
      {paired.map((machine) => (
        <MachineRow
          key={machine.instanceId}
          machine={machine}
          machines={machines}
          sameName={(names.get(machine.name) ?? 0) > 1}
        />
      ))}
    </ListSection>
  );
}

function MachineRow({
  machine,
  machines,
  sameName,
}: {
  readonly machine: PairedMachine;
  readonly machines: MachinesSnapshot | null;
  readonly sameName: boolean;
}) {
  const navigation = useNavigation();
  const { info } = useServerInfo(machine.instanceId);
  const { reachability } = useMachineLog(machine.instanceId);
  const connection = machines?.machines.find(
    (entry) => entry.id === machine.instanceId,
  )?.connection;
  const nowMs = useNow(false);
  const view = machineView(machine, connection, info, reachability, nowMs);
  const id = `${machine.instanceId.slice(0, 12)}…`;
  const description = [sameName ? `ID ${id}` : null, view.note, view.progress ?? view.seen]
    .filter(Boolean)
    .join("\n");
  return (
    <ListRow
      label={machine.name}
      detail={CONNECTION_VOCABULARY[view.status.kind].label}
      description={description || undefined}
      accessory={<MachineStatusMark status={view.status} />}
      onPress={() =>
        navigation.navigate("Settings", {
          screen: "Machine",
          params: { machine: machine.instanceId },
        })
      }
      testID={`machine.${machine.instanceId.slice(0, 12)}`}
    />
  );
}
