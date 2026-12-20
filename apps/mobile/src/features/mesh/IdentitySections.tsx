import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import type { NodeStatus } from "../../../modules/noli-mesh";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import {
  acknowledgeMeshStateReset,
  meshResetTargets,
  meshStateResetTargets,
  resetMeshIdentity,
} from "../../connection/mesh/machines";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { confirmResetIdentity, confirmStateResetAcknowledged } from "./confirmations";
import { type MeshCommands, settled } from "./hooks";
import { stateResetCopy } from "./stage";
import { THIS_DEVICE_SYMBOL } from "../../lib/thisDeviceSymbol";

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
  const targets = useAtomCommand(meshStateResetTargets, "mesh state reset targets");
  const reason = props.status?.state_reset;
  if (reason === undefined) return null;
  const { commands } = props;
  return (
    <SettingsSection title={gt`This device has a new identity`}>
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
          // Counted from what the follower would delete, and only that is deleted: anything
          // more by the time it runs fails it, and the user is asked again.
          void commands.run("acknowledge", async () => {
            const bindings = await settled(targets(undefined));
            await confirmStateResetAcknowledged(
              bindings.map((binding) => binding.environmentId),
              () => void commands.run("acknowledge", () => settled(acknowledge(bindings))),
            );
          })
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
  const targets = useAtomCommand(meshResetTargets, "mesh reset targets");
  const { commands, status } = props;
  return (
    <SettingsSection
      title={gt`Identity`}
      footer={gt`Lost this device? On each machine, revoke it in Noli › Settings › Environments › Noli Mesh, then remove it in the Tailscale admin console. A device that is offline can't be erased from here.`}
    >
      {status?.instance_id ? (
        <ListRowLayout
          icon={THIS_DEVICE_SYMBOL}
          label={gt`This device's ID`}
          description={status.instance_id}
        />
      ) : null}
      <ListActionRow
        icon="trash"
        tone="danger"
        label={gt`Reset this device's identity`}
        loading={commands.busy === "reset"}
        disabled={commands.busy !== null || status === null}
        onPress={() =>
          void commands.run("reset", async () => {
            const bindings = await settled(targets(undefined));
            await confirmResetIdentity(
              bindings.map((binding) => binding.environmentId),
              () =>
                void commands.run("reset", async () => {
                  // Done, but what this phone keeps for the old machines could not be deleted:
                  // said now, since they stay listed as no longer paired.
                  const outcome = await settled(reset(bindings));
                  if (outcome === "leftover") {
                    Dialog.alert(
                      gt`This device's identity was reset`,
                      gt`What it keeps for your earlier machines could not be deleted yet. Forget each of them below before you pair it again.`,
                    );
                  } else if (outcome === "incomplete") {
                    Dialog.alert(
                      gt`This device's identity was reset`,
                      gt`Its old key could not be deleted yet. Noli Mesh deletes it the next time it starts.`,
                    );
                  }
                }),
            );
          })
        }
      />
    </SettingsSection>
  );
}
