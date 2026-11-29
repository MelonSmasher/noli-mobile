import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useContext, useEffect, useState } from "react";

import { useAppActive, useScreenFocused } from "../../brand/clock/BrandClock";
import { AppDataContext, useServer, useServerInfo } from "../../data";
import { CONNECTION_VOCABULARY } from "../../ui/ConnectionStatusPill";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Notice } from "../../ui/Notice";
import { Screen } from "../../ui/Screen";
import { RecoveryOutcomeSection, useMeshPort, useRecoveryActions } from "../onboarding";
import { useMachineSnapshot, useNodeStatus, useNow } from "../onboarding/hooks";
import { useLocalData } from "../onboarding/local-data";
import { machineList } from "../onboarding/machines";
import { useMachineLog } from "./ConnectionLogProvider";
import { ago, machineView, REACHABILITY_NOTE } from "./machine-view";
import { MachineStatusMark } from "./MachineStatusMark";
import { agentRows, connectionRows, type InfoRow, versionRows } from "./server-info";
import { shownPreferences } from "./server-preferences";
import { usePreferenceSnapshot } from "./usePreferenceSnapshot";

type Props = StaticScreenProps<{ machine: string }>;

function InfoRows({
  rows,
  prefix,
}: {
  readonly rows: readonly InfoRow[];
  readonly prefix: string;
}) {
  return rows.map((row, index) => (
    <ListRow
      key={`${row.label}-${index}`}
      label={row.label}
      detail={row.value}
      detailMono={row.mono}
      detailTestID={`${prefix}.${index}`}
    />
  ));
}

/**
 * Settings → Machines → one machine: its status and why,
 * Reconnect and Forget, what runs there, and the server preferences that
 * shape what this phone sees, read only. Nothing here configures the server.
 */
export function MachineScreen({ route }: Props) {
  const machineId = route.params.machine;
  const navigation = useNavigation();
  // Null in render tests: the page renders like the passive data hooks do.
  const data = useContext(AppDataContext);
  const port = useMeshPort();
  const recovery = useRecoveryActions(port, useLocalData());
  const snapshot = useNodeStatus(port);
  const machines = useMachineSnapshot(port);
  const server = useServer(machineId);
  const { info, savedMs, source } = useServerInfo(machineId);
  const log = useMachineLog(machineId);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);

  const machine = snapshot
    ? machineList(snapshot.status, machines).paired.find((entry) => entry.instanceId === machineId)
    : undefined;
  const connection = machines?.machines.find((entry) => entry.id === machineId)?.connection;
  const connected = connection?.state === "connected";
  // Read only while someone can see it: a pushed page (Connection log) or
  // the app in the background closes the stream; raw streams aren't paused
  // with the app.
  const focused = useScreenFocused();
  const appActive = useAppActive();
  const preferences = usePreferenceSnapshot(machineId, connected && focused && appActive);
  const nowMs = useNow(false);

  const name = machine?.name;
  useEffect(() => {
    if (name) navigation.setOptions({ title: name });
  }, [navigation, name]);

  if (!machine) {
    return (
      <Screen testID="machine.screen">
        <RecoveryOutcomeSection recovery={recovery} />
        {recovery.outcome ? null : (
          <EmptyState
            variant="card"
            title="Not paired"
            detail="This phone isn't paired with this machine. Pair it from Machines & Noli Mesh."
            testID="machine.missing"
          />
        )}
      </Screen>
    );
  }

  const view = machineView(machine, connection, info, log.reachability, nowMs);
  const reconnect = () => {
    // Without the data layer there is no server, and the row is disabled.
    if (!data) return;
    setReconnecting(true);
    setReconnectError(null);
    data
      .reconnect(machineId)
      .catch((error: unknown) =>
        setReconnectError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => setReconnecting(false));
  };
  const prefs = preferences.snapshot ? shownPreferences(preferences.snapshot) : [];
  const infoFooter =
    info && source === "cache" && savedMs !== null
      ? `As ${machine.name} reported it ${ago(savedMs, nowMs)}.`
      : undefined;

  return (
    <Screen testID="machine.screen">
      <ListSection footer={REACHABILITY_NOTE} testID="machine.status">
        <ListRow
          label={machine.name}
          detail={CONNECTION_VOCABULARY[view.status.kind].label}
          detailTestID="machine.status.label"
          description={view.note ?? undefined}
          accessory={<MachineStatusMark status={view.status} testID="machine.statusMark" />}
          testID="machine.headline"
        />
        {view.progress ? (
          <ListRow label="Now" description={view.progress} testID="machine.progress" />
        ) : null}
        {view.seen ? <ListRow label="Seen" description={view.seen} testID="machine.seen" /> : null}
      </ListSection>

      <ListSection>
        <ListRow
          label={reconnecting ? "Reconnecting" : "Reconnect"}
          disabled={connected || reconnecting || server === null}
          onPress={reconnect}
          testID="machine.reconnect"
        />
        <ListRow
          label={`Forget ${machine.name}`}
          labelTone="bad"
          disabled={recovery.busy}
          onPress={() => recovery.forget(machine)}
          testID="machine.forget"
        />
      </ListSection>
      {reconnectError ? (
        <Notice
          tone="bad"
          title="Couldn't reconnect"
          detail={reconnectError}
          testID="machine.reconnectError"
        />
      ) : null}
      <RecoveryOutcomeSection recovery={recovery} />

      {info ? (
        <>
          <ListSection title="Noli" footer={infoFooter} testID="machine.versions">
            <InfoRows rows={versionRows(info)} prefix="machine.version" />
          </ListSection>
          <ListSection
            title="Agents"
            footer={`Updates and setup run in the Noli desktop app on ${machine.name}.`}
            testID="machine.agents"
          >
            <InfoRows rows={agentRows(info)} prefix="machine.agent" />
          </ListSection>
          <ListSection title="Connected services" testID="machine.services">
            <InfoRows rows={connectionRows(info)} prefix="machine.service" />
          </ListSection>
        </>
      ) : (
        <ListSection footer={`Connect to read what runs on ${machine.name}.`}>
          <ListRow label="Noli" detail="Not read yet" detailTestID="machine.versions.none" />
        </ListSection>
      )}
      {server && server.features.length > 0 ? (
        <ListSection
          title="Features"
          footer="What this app and the machine agreed to use on the last connection."
        >
          <ListRow
            label="Features"
            detail={[...server.features].sort().join(", ")}
            detailMono
            detailTestID="machine.features"
          />
        </ListSection>
      ) : null}

      <ListSection
        title="Server preferences"
        footer={[
          "Read only. Change on desktop: Noli → Settings on any of your machines.",
          preferences.snapshot?.pending ? `Saved, still being applied on ${machine.name}.` : null,
          preferences.source === "cache" && preferences.savedMs !== null
            ? `As last read ${ago(preferences.savedMs, nowMs)}.`
            : null,
          prefs.length > 0 && preferences.error ? `Not updating: ${preferences.error}` : null,
        ]
          .filter(Boolean)
          .join(" ")}
        testID="machine.preferences"
      >
        {prefs.length > 0 ? (
          prefs.map((pref) => (
            <ListRow
              key={pref.field}
              label={pref.label}
              labelTone={pref.conflict ? "warn" : "text"}
              detail={pref.value}
              description={`${pref.source} · Change on desktop`}
              detailTestID={`machine.pref.${pref.field}`}
              testID={`machine.pref.${pref.field}.row`}
            />
          ))
        ) : (
          <ListRow
            label="Preferences"
            description={
              preferences.error ??
              (connected ? "Reading…" : `Connect to read ${machine.name}'s preferences.`)
            }
            testID="machine.preferences.none"
          />
        )}
      </ListSection>

      <ListSection>
        <ListRow
          label="Connection log"
          detail={`${log.entries.length}`}
          onPress={() =>
            navigation.navigate("Settings", {
              screen: "ConnectionLog",
              params: { machine: machineId },
            })
          }
          testID="machine.log"
        />
        <ListRow label="Machine ID" detail={machineId} detailMono detailTestID="machine.id" />
      </ListSection>
    </Screen>
  );
}
