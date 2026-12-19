import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import type { NodeStatus } from "../../../modules/noli-mesh";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { acknowledgeMeshStateReset, resetMeshIdentity } from "../../connection/mesh/machines";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { confirmResetIdentity, confirmStateResetAcknowledged } from "./confirmations";
import { type MeshCommands, settled } from "./hooks";
import { useMeshEnvironmentIds } from "./MachinesSection";
import { stateResetCopy } from "./stage";

/**
 * Mesh Core replaced this phone's identity. Until the user acknowledges it, the machines paired
 * with the old one stay registered, suspended, with their data.
 */
export function StateResetSection(props: {
  readonly status: NodeStatus | null;
  readonly commands: MeshCommands;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const acknowledge = useAtomCommand(acknowledgeMeshStateReset, "mesh acknowledge state reset");
  const environmentIds = useMeshEnvironmentIds(props.status);
  const reason = props.status?.state_reset;
  if (reason === undefined) return null;
  const { commands } = props;
  return (
    <SettingsSection title={gt`This phone has a new identity`}>
      <View className="px-4 py-3">
        <Text textRole="footnote" className="text-foreground">
          {stateResetCopy(reason, resolve)}
        </Text>
      </View>
      <ListActionRow
        icon="arrow.triangle.2.circlepath"
        label={gt`Start over with the new identity`}
        loading={commands.busy === "acknowledge"}
        disabled={commands.busy !== null}
        onPress={() =>
          void confirmStateResetAcknowledged(
            environmentIds,
            () => void commands.run("acknowledge", () => settled(acknowledge(undefined))),
          )
        }
      />
    </SettingsSection>
  );
}

/** This phone's own Mesh identity, and its reset. */
export function IdentitySection(props: {
  readonly status: NodeStatus | null;
  readonly commands: MeshCommands;
}) {
  const gt = useGT();
  const reset = useAtomCommand(resetMeshIdentity, "mesh reset identity");
  const environmentIds = useMeshEnvironmentIds(props.status);
  const { commands, status } = props;
  return (
    <SettingsSection
      title={gt`Identity`}
      footer={gt`Lost this phone? On each machine, revoke it in Noli › Settings › Connections › Noli Mesh, then remove it in the Tailscale admin console. A phone that is offline can't be erased from here.`}
    >
      {status?.instance_id ? (
        <ListRowLayout icon="iphone" label={gt`This phone's ID`} description={status.instance_id} />
      ) : null}
      <ListActionRow
        icon="trash"
        tone="danger"
        label={gt`Reset this phone's identity`}
        loading={commands.busy === "reset"}
        disabled={commands.busy !== null || status === null}
        onPress={() =>
          void confirmResetIdentity(
            environmentIds,
            () => void commands.run("reset", () => settled(reset(undefined))),
          )
        }
      />
    </SettingsSection>
  );
}
