import { useNavigation } from "@react-navigation/native";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { NoliWordmark } from "../brand";
import { useInboxes, useServers } from "../data";
import { homeConnection, serverStatus } from "../features/inbox/model/connection";
import { ConnectionDot } from "../ui/ConnectionStatusPill";
import { SPACE } from "../ui/metrics";
import { Touchable } from "../ui/Touchable";
import { useRouteVisible } from "./useRouteVisible";

/**
 * Home's header wordmark (the left bar item): the Noli wordmark, whose trail
 * dots stream while any agent runs on a connected machine (desktop
 * working-logo cadence, shared brand clock), with a dot for every paired
 * machine's connection. Tap opens Machines & Noli Mesh.
 */
export function HomeTitle() {
  const navigation = useNavigation();
  const visible = useRouteVisible();
  const servers = useServers();
  const ids = useMemo(() => servers.map((server) => server.machineId), [servers]);
  const inboxes = useInboxes(ids, { enabled: visible });
  const working = servers.some(
    (server) =>
      server.online &&
      (inboxes
        .get(server.machineId)
        ?.threads.some(
          (thread) => thread.activity === "running" || thread.activity === "starting",
        ) ??
        false),
  );
  // From the data layer's connection; per-machine statuses add keyChanged.
  const connection = homeConnection(
    servers.map((server) => ({ label: server.label, status: serverStatus(server) })),
  );
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={[
        "Noli",
        working ? "agents working" : null,
        connection?.detail ?? "no machines paired",
        "machines and connection",
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={() => navigation.navigate("Settings", { screen: "Machines", initial: false })}
      style={styles.title}
      testID="home.title"
    >
      <NoliWordmark working={working} height={22} testID="home.wordmark" />
      {connection ? (
        <View testID={`home.connection.${connection.status.kind}`}>
          <ConnectionDot status={connection.status} />
        </View>
      ) : null}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  title: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
});
