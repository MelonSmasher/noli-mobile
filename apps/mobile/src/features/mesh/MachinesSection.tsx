import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { ConnectionVersionSkew } from "@noli/client-runtime/connection";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useEffect, useState } from "react";
import { View } from "react-native";

import { type NodeStatus, NoliMesh } from "../../../modules/noli-mesh";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Notice } from "../../components/ui/Notice";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { environmentCatalog } from "../../connection/catalog";
import {
  confirmForgetMachine,
  forgetMachine,
  forgetPairedMachine,
  forgetRetiredEnvironment,
  forgettingEnvironmentsAtom,
  handOverMachine,
  deniedMachinesAtom,
  pendingMachinesAtom,
  retryMachine,
  retryPairedMachine,
  serverUpdateAtom,
  setMachineEnabled,
  storedMachinesAtom,
} from "../../connection/mesh/machines";
import type { MessageResolver } from "../../i18n/messages";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { environmentStatusText } from "../connection/environmentStatusText";
import { openAddMachine, openPairAgain } from "../connection/openAddMachine";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  confirmForgetUnregistered,
  confirmHandOver,
  confirmRetiredAcknowledged,
} from "./confirmations";
import { type MeshCommands, settled } from "./hooks";
import {
  canHandOver,
  machineDescription,
  type MeshMachineRow,
  meshMachines,
  ownEntry,
  type RetiredRow,
} from "./machine-list";
import { ServerUpdate } from "./ServerUpdate";

function connectionText(
  summary: ConnectedEnvironmentSummary | undefined,
  resolve: MessageResolver,
): string | null {
  if (summary === undefined) return null;
  return environmentStatusText(
    {
      phase: summary.connectionState,
      error: summary.connectionError,
      ...(summary.i18nConnectionError === undefined
        ? {}
        : { i18nError: summary.i18nConnectionError }),
      traceId: summary.connectionErrorTraceId,
    },
    resolve,
  );
}

function MachineRow(props: {
  readonly row: MeshMachineRow;
  readonly summary: ConnectedEnvironmentSummary | undefined;
  /** Its version skew, while the registration carries one. */
  readonly skew: ConnectionVersionSkew | undefined;
  /** This phone's node is online: nothing reaches a machine otherwise. */
  readonly online: boolean;
  readonly commands: MeshCommands;
  readonly showDetails: boolean;
  readonly onForgotten: (message: string) => void;
  /** A machine's name as its own row shows it, told apart from others of that name. */
  readonly nameOf: (instanceId: string) => string | undefined;
  /** It refused this phone: it can be paired again, keeping what this phone holds of it. */
  readonly refused: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const { row, commands } = props;
  const state = row.state;
  const forget = useAtomCommand(forgetMachine, "mesh forget");
  const forgetPaired = useAtomCommand(forgetPairedMachine, "mesh forget paired machine");
  const retry = useAtomCommand(retryMachine, "mesh retry");
  const retryPaired = useAtomCommand(retryPairedMachine, "mesh retry paired machine");
  const setEnabled = useAtomCommand(setMachineEnabled, "mesh machine switch");
  const handOver = useAtomCommand(handOverMachine, "mesh hand over");
  const registry = useContext(RegistryContext);
  const busy = commands.busy !== null;

  const forgetRow = () => {
    if (state.kind === "registered") {
      // Counted inside a command: a second tap while it counts opens no second dialog.
      void commands.run("forget", () =>
        confirmForgetMachine(
          { environmentId: state.environmentId, label: row.name },
          () =>
            void commands.run("forget", async () => {
              const outcome = await settled(
                forget({ instanceId: row.instanceId, environmentId: state.environmentId }),
              );
              props.onForgotten(
                outcome === "takenOver"
                  ? gt`Another machine took that environment back meanwhile, so nothing was deleted.`
                  : outcome === "moved"
                    ? gt`${{ machine: row.name }} moved to another environment meanwhile, so nothing was deleted. Forget it again to see what that deletes.`
                    : outcome === "changed"
                      ? gt`That environment changed meanwhile, so nothing was deleted.`
                      : gt`${{ machine: row.name }} was forgotten.`,
              );
            }),
        ),
      );
      return;
    }
    confirmForgetUnregistered(
      row.name,
      () =>
        void commands.run("forget", async () => {
          const outcome = await settled(forgetPaired(row.instanceId));
          props.onForgotten(
            outcome === "nowRegistered"
              ? gt`${{ machine: row.name }} finished setting up meanwhile, so nothing was done. Forget it again to see what that deletes.`
              : gt`${{ machine: row.name }} was forgotten.`,
          );
        }),
    );
  };

  const buttons: Array<{ key: string; label: string; tone?: "danger"; onPress: () => void }> = [];
  if (state.kind === "registered" && state.enabled && row.paired !== false) {
    buttons.push({
      key: "retry",
      label: gt`Retry`,
      onPress: () =>
        void commands.run("retry", async () => {
          await settled(retry(state.environmentId));
          // Back online, or with a newer release found meanwhile, it may offer an update now.
          if (props.skew !== undefined) {
            registry.refresh(
              serverUpdateAtom(state.environmentId, row.instanceId, props.skew.serverVersion),
            );
          }
        }),
    });
  }
  // Its page reads the registry's entry, which a stored machine may not have installed yet.
  if (state.kind === "registered" && props.showDetails && props.summary !== undefined) {
    buttons.push({
      key: "details",
      label: gt`Details`,
      onPress: () =>
        navigation.navigate("SettingsEnvironmentDetail", { environmentId: state.environmentId }),
    });
  }
  if (state.kind === "denied" || state.kind === "older" || state.kind === "waiting") {
    buttons.push({
      key: "retry",
      label: gt`Retry`,
      onPress: () => void commands.run("retry", () => settled(retryPaired(row.instanceId))),
    });
  }
  // As Retry: a machine switched off is not asked again, so pairing it again would change nothing.
  const refusedLive =
    props.refused && state.kind === "registered" && state.enabled && row.paired !== false;
  if (refusedLive || state.kind === "denied") {
    buttons.push({
      key: "pairAgain",
      label: gt`Pair again`,
      onPress: () => openPairAgain(row.instanceId),
    });
  }
  if (state.kind === "waiting" && state.holder !== null && canHandOver(state)) {
    // The claim the user confirms is the one handed over; a changed one hands nothing over.
    const claim = {
      instanceId: row.instanceId,
      holderInstanceId: state.holder.instanceId,
      environmentId: state.holder.environmentId,
    };
    // Named as its own row names it, or else with its instance, so the user knows which record.
    const holder =
      props.nameOf(state.holder.instanceId) ??
      `${state.holder.label} (${state.holder.instanceId.slice(0, 8)})`;
    buttons.push({
      key: "handOver",
      label: gt`Use the older record's data`,
      onPress: () =>
        confirmHandOver(
          row.name,
          holder,
          () => void commands.run("handOver", () => settled(handOver(claim))),
        ),
    });
  }
  buttons.push({ key: "forget", label: gt`Forget`, tone: "danger", onPress: forgetRow });

  return (
    <ListRowLayout
      icon="desktopcomputer"
      label={row.name}
      description={machineDescription(row, connectionText(props.summary, resolve), resolve)}
      meta={
        <>
          {props.online &&
          state.kind === "registered" &&
          state.enabled &&
          row.paired !== false &&
          props.skew?.behind === "server" ? (
            <ServerUpdate
              environmentId={state.environmentId}
              instanceId={row.instanceId}
              refusedVersion={props.skew.serverVersion}
              machine={row.name}
              commands={commands}
            />
          ) : null}
          <View className="flex-row flex-wrap gap-2 pt-1">
            {buttons.map((button) => (
              <Button
                key={button.key}
                size="compact"
                tone={button.tone ?? "secondary"}
                label={button.label}
                accessibilityLabel={`${button.label}, ${row.name}`}
                disabled={busy}
                onPress={button.onPress}
              />
            ))}
          </View>
        </>
      }
      accessory={
        state.kind === "registered" ? (
          <ThemedSwitch
            accessibilityLabel={gt`Connect to ${{ machine: row.name }}`}
            disabled={busy}
            value={state.enabled}
            onValueChange={(enabled) =>
              void commands.run("switch", () =>
                settled(setEnabled({ environmentId: state.environmentId, enabled })),
              )
            }
          />
        ) : undefined
      }
    />
  );
}

function RetiredSection(props: {
  readonly retired: readonly RetiredRow[];
  readonly commands: MeshCommands;
  readonly onForgotten: (message: string) => void;
}) {
  const gt = useGT();
  const forget = useAtomCommand(forgetRetiredEnvironment, "mesh forget retired environment");
  if (props.retired.length === 0) return null;
  // Two earlier environments of one machine read alike: each is told apart by its own id.
  const names = new Map<string, number>();
  for (const retired of props.retired) {
    names.set(retired.machineName, (names.get(retired.machineName) ?? 0) + 1);
  }
  const shown = (retired: RetiredRow): RetiredRow =>
    (names.get(retired.machineName) ?? 0) > 1
      ? {
          ...retired,
          machineName: `${retired.machineName} (${retired.environmentId.slice(0, 12)})`,
        }
      : retired;
  return (
    <SettingsSection
      title={
        props.retired.every((retired) => retired.deleting === true)
          ? gt`Unfinished deletions`
          : gt`Reset machines`
      }
      footer={
        props.retired.every((retired) => retired.deleting === true)
          ? gt`A deletion you confirmed has not finished yet. Tap it to try again.`
          : gt`This device keeps what it cached from a machine's earlier environment until you let it go.`
      }
    >
      {props.retired.map(shown).map((retired) => {
        const acknowledge = async () => {
          const outcome = await settled(
            forget({ instanceId: retired.instanceId, environmentId: retired.environmentId }),
          );
          props.onForgotten(
            outcome === "takenOver"
              ? gt`${{ machine: retired.machineName }} took that environment back meanwhile, so nothing was deleted.`
              : outcome === "changed"
                ? gt`That environment changed meanwhile, so nothing was deleted.`
                : retired.deleting === true
                  ? gt`What this device kept from ${{ machine: retired.machineName }} is deleted.`
                  : gt`What this device kept from before ${{ machine: retired.machineName }} was reset is deleted.`,
          );
        };
        return (
          <ListActionRow
            key={retired.environmentId}
            icon="exclamationmark.triangle"
            // A removal the user already confirmed that has not finished: a tap tries it again.
            label={
              retired.deleting === true
                ? gt`Still deleting what this device kept from ${{ machine: retired.machineName }}`
                : gt`${{ machine: retired.machineName }} was reset`
            }
            description={
              retired.deleting === true
                ? gt`Try again`
                : gt`Delete what this device kept from before`
            }
            loading={props.commands.busy === "forget"}
            disabled={props.commands.busy !== null}
            onPress={() =>
              retired.deleting === true
                ? void props.commands.run("forget", acknowledge)
                : // Counted inside a command: a second tap while it counts opens no second dialog.
                  void props.commands.run("forget", () =>
                    confirmRetiredAcknowledged(
                      retired,
                      () => void props.commands.run("forget", acknowledge),
                    ),
                  )
            }
          />
        );
      })}
    </SettingsSection>
  );
}

/**
 * The paired machines with their presence, connection, switch, Retry and Forget; those waiting
 * for a registration; the environments of machines that were reset; and Pair another.
 */
export function MachinesSection(props: {
  readonly status: NodeStatus | null;
  readonly commands: MeshCommands;
  /** Settings links each machine to its page; a sheet over the workspace does not. */
  readonly showDetails?: boolean;
}) {
  const gt = useGT();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const pending = useAtomValue(pendingMachinesAtom);
  const stored = useAtomValue(storedMachinesAtom);
  const refused = useAtomValue(deniedMachinesAtom);
  const environments = useWorkspaceEnvironments();
  const [notice, setNotice] = useState<string | null>(null);
  const online = props.status?.state === "online";
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- presence comes only from discovery: the tailnet is probed once each time the list opens with the node online
  useEffect(() => {
    if (online) void NoliMesh.discover().catch(() => {});
  }, [online]);
  const forgetting = useAtomValue(forgettingEnvironmentsAtom);
  const list = meshMachines({
    status: props.status,
    entries: catalog.entries,
    stored,
    pending,
    forgetting,
  });
  const summaries = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  return (
    <View className="gap-6">
      {notice ? <Notice message={notice} onDismiss={() => setNotice(null)} /> : null}
      <SettingsSection
        title={gt`Paired machines`}
        footer={
          list.machines.length === 0
            ? gt`No machines are paired with this device yet.`
            : gt`Each machine approved this device in its own Noli app. Forget one to stop trusting it here.`
        }
      >
        {list.machines.map((row) => {
          const own = ownEntry(catalog.entries, row);
          return (
            <MachineRow
              key={row.instanceId}
              row={row}
              summary={
                row.state.kind === "registered" && own !== undefined
                  ? summaries.get(row.state.environmentId)
                  : undefined
              }
              skew={own?.versionSkew}
              online={online}
              commands={props.commands}
              showDetails={props.showDetails ?? true}
              onForgotten={setNotice}
              refused={refused.has(row.instanceId)}
              nameOf={(instanceId) =>
                list.machines.find((machine) => machine.instanceId === instanceId)?.name
              }
            />
          );
        })}
        <ListActionRow
          icon="plus"
          label={list.machines.length === 0 ? gt`Pair a machine` : gt`Pair another machine`}
          onPress={openAddMachine}
        />
      </SettingsSection>
      <RetiredSection retired={list.retired} commands={props.commands} onForgotten={setNotice} />
    </View>
  );
}
