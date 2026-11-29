import { useNavigation } from "@react-navigation/native";
import { useMemo } from "react";

import { useAppData, useServerInfos, useServers } from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { Icon } from "../../ui/Icon";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { machineAvailability } from "./model/machines";
import { useNow } from "../inbox/useNow";

/**
 * New thread, step 1: the machine to start on. Only connected machines with
 * OMP are selectable; the others are listed disabled with the reason
 * (connection failure codes verbatim, OMP not installed, last seen).
 */
export function NewThreadMachineScreen() {
  const navigation = useNavigation();
  const data = useAppData();
  const { colors } = useTheme();
  const visible = useRouteVisible();
  const servers = useServers();
  const ids = useMemo(() => servers.map((server) => server.machineId), [servers]);
  const infos = useServerInfos(ids, { enabled: visible });
  const now = useNow();
  if (servers.length === 0) {
    return (
      <Screen centred testID="newThread.machine">
        <EmptyState
          title="No machines paired"
          detail="A new thread starts on one of your machines. Pair a machine first."
          action={{
            label: "Pair a machine",
            onPress: () => navigation.navigate("Pair"),
            testID: "newThread.pair",
          }}
          testID="newThread.machine.empty"
        />
      </Screen>
    );
  }
  return (
    <Screen testID="newThread.machine">
      <ListSection
        title="Start on"
        footer="Threads run on the machine you choose; its projects and folders are on that machine."
      >
        {servers.map((server) => {
          const availability = machineAvailability(
            server,
            infos.get(server.machineId)?.info?.agents,
            now,
          );
          return (
            <ListRow
              key={server.machineId}
              leading={<Icon name="machine" color={colors.text2} />}
              label={server.label}
              description={
                availability.selectable
                  ? undefined
                  : [availability.reason, availability.detail].filter(Boolean).join(" · ")
              }
              disabled={!availability.selectable}
              onPress={
                availability.selectable
                  ? () =>
                      navigation.navigate("NewThread", {
                        screen: "NewThreadProject",
                        params: { machine: server.machineId },
                      })
                  : undefined
              }
              accessory={
                !availability.selectable && availability.retry ? (
                  <Button
                    label="Retry"
                    tone="neutral"
                    onPress={() => void data.reconnect(server.machineId)}
                    testID={`newThread.machine.retry.${server.machineId}`}
                  />
                ) : undefined
              }
              testID={`newThread.machine.${server.machineId}`}
            />
          );
        })}
      </ListSection>
    </Screen>
  );
}
