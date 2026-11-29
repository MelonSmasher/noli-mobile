import { useNavigation } from "@react-navigation/native";
import { useContext, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  AppDataContext,
  useGateway,
  useServerInfo,
  useServers,
  type ServerEntry,
} from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { EmptyState } from "../../ui/EmptyState";
import { useWindowLayout } from "../../ui/layout";
import { SPACE } from "../../ui/metrics";
import { Screen } from "../../ui/Screen";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { machineHealth } from "./health";
import { useMachineFilterHeader } from "./MachineFilter";
import { readerFor, snapshotStore, useMinuteClock } from "./hooks";
import { MachineHealth } from "./MachineHealth";
import { comparisonRevision, ModelComparison } from "./ModelComparison";
import { PERIODS, periodOf, TABS, type MetricsTab, type PeriodId } from "./periods";
import { UsagePanel } from "./UsagePanel";
import type { GatewayReader } from "./usage-page";

/**
 * Settings → Metrics (T3 puts Usage in Settings): Usage, Costs
 * and Model comparison from the Gateway ledger, plus machine health as each
 * server reports it. Read-only: prices, accounts and policy are set on
 * desktop (they are Admin). The Gateway stream is open only while this screen is
 * visible; the data layer closes every stream in the background.
 */
export function MetricsScreen() {
  const navigation = useNavigation();
  const data = useContext(AppDataContext);
  const servers = useServers();
  const visible = useRouteVisible();
  const now = useMinuteClock();
  const layout = useWindowLayout();
  const [tab, setTab] = useState<MetricsTab>("usage");
  const [periodId, setPeriodId] = useState<PeriodId>("week");
  const read = useMemo(() => readerFor(data), [data]);
  const snapshots = useMemo(() => snapshotStore(data, servers), [data, servers]);
  const width = layout.width - SPACE.md * 2;

  if (!servers.length) {
    return (
      <Screen centred testID="metrics.screen">
        <EmptyState
          title="No machines"
          detail="Pair a machine to see its usage, costs, model comparison and health."
          action={{
            label: "Pair a machine",
            onPress: () => navigation.navigate("Pair"),
            testID: "metrics.pair",
          }}
          testID="metrics.empty"
        />
      </Screen>
    );
  }

  return (
    <Screen testID="metrics.screen">
      <View style={styles.controls}>
        <SegmentedControl
          segments={TABS}
          value={tab}
          onChange={setTab}
          accessibilityLabel="Metrics pages"
          testID="metrics.tabs"
        />
        {tab === "usage" || tab === "costs" ? (
          <SegmentedControl
            segments={PERIODS.map((period) => ({ value: period.id, label: period.label }))}
            value={periodId}
            onChange={setPeriodId}
            accessibilityLabel="Period"
            testID="metrics.period"
          />
        ) : null}
      </View>
      {tab === "usage" || tab === "costs" ? (
        <UsagePanel
          mode={tab}
          period={periodOf(periodId)}
          servers={servers}
          read={read}
          snapshots={snapshots}
          visible={visible}
          now={now}
          width={width}
        />
      ) : tab === "models" ? (
        <ModelsTab servers={servers} read={read} visible={visible} width={width} />
      ) : (
        <HealthTab servers={servers} visible={visible} now={now} />
      )}
    </Screen>
  );
}

function pickMachine(
  servers: readonly ServerEntry[],
  picked: string | null,
  onlyOnline: boolean,
): ServerEntry | null {
  const candidates = onlyOnline ? servers.filter((server) => server.online) : servers;
  return (
    candidates.find((server) => server.machineId === picked) ?? candidates[0] ?? servers[0] ?? null
  );
}

function ModelsTab({
  servers,
  read,
  visible,
  width,
}: {
  readonly servers: readonly ServerEntry[];
  readonly read: GatewayReader;
  readonly visible: boolean;
  readonly width: number;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const machine = pickMachine(servers, picked, true)!;
  const connected = useMemo(() => servers.filter((server) => server.online), [servers]);
  const gateway = useGateway(machine.machineId, { enabled: visible && machine.online });
  const { info } = useServerInfo(machine.machineId, { enabled: visible });
  const revision = comparisonRevision(gateway.policy?.revision, gateway.accounts, info);
  useMachineFilterHeader(
    useMemo(
      () =>
        connected.length > 1
          ? {
              options: connected.map((server) => ({ key: server.machineId, label: server.label })),
              picked: machine.machineId,
              onPick: (key: string | null) => {
                if (key) setPicked(key);
              },
              allLabel: null,
              testID: "metrics.models.machines",
            }
          : null,
      [connected, machine.machineId],
    ),
  );
  return (
    <View style={styles.tab}>
      <ModelComparison
        machineId={machine.machineId}
        machineLabel={machine.label}
        connected={machine.online}
        read={read}
        revision={revision}
        width={width}
      />
    </View>
  );
}

function HealthTab({
  servers,
  visible,
  now,
}: {
  readonly servers: readonly ServerEntry[];
  readonly visible: boolean;
  readonly now: number;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const machine = pickMachine(servers, picked, false)!;
  const info = useServerInfo(machine.machineId, { enabled: visible });
  const sections = machineHealth({
    info: info.info,
    connection: machine.connection,
    source: info.source,
    savedMs: info.savedMs ?? machine.cachedAtMs,
    now,
  });
  useMachineFilterHeader(
    useMemo(
      () =>
        servers.length > 1
          ? {
              options: servers.map((server) => ({
                key: server.machineId,
                label: server.label,
                subtitle: server.online ? undefined : "Offline",
              })),
              picked: machine.machineId,
              onPick: (key: string | null) => {
                if (key) setPicked(key);
              },
              allLabel: null,
              testID: "metrics.health.machines",
            }
          : null,
      [servers, machine.machineId],
    ),
  );
  return (
    <View style={styles.tab}>
      <MachineHealth sections={sections} />
    </View>
  );
}

const styles = StyleSheet.create({
  controls: { gap: SPACE.sm },
  tab: { gap: SPACE.lg },
});
