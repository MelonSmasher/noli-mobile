import type { StaticScreenProps } from "@react-navigation/native";
import { Share } from "react-native";

import { useServer } from "../../data";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import { exportText, type LogState } from "./connection-log";
import { useMachineLog } from "./ConnectionLogProvider";
import { useNow } from "../onboarding/hooks";
import { at } from "./machine-view";

type Props = StaticScreenProps<{ machine: string }>;

const STATE: Readonly<Record<LogState, string>> = {
  connecting: "Connecting",
  connected: "Connected",
  reconnecting: "Reconnecting",
  failed: "Failed",
  offline: "Offline",
};

/**
 * Settings → Machines → a machine → Connection log: what this phone saw of
 * the connection, newest first. Kept on this phone without credentials;
 * Export hands the text to the share sheet and nowhere else.
 */
export function ConnectionLogScreen({ route }: Props) {
  const machineId = route.params.machine;
  const server = useServer(machineId);
  const { entries } = useMachineLog(machineId);
  const nowMs = useNow(false);
  if (entries.length === 0) {
    return (
      <Screen centred testID="connectionLog.screen">
        <EmptyState
          title="Nothing logged yet"
          detail="Connection changes for this machine appear here while Noli runs."
          testID="connectionLog.empty"
        />
      </Screen>
    );
  }
  const label = server?.label ?? machineId.slice(0, 12);
  return (
    <Screen testID="connectionLog.screen">
      <ListSection footer="Kept on this phone with no keys, tokens, addresses or messages. Forgetting the machine, resetting Noli Mesh or clearing the cache deletes it.">
        <ListRow
          label="Export log"
          onPress={() =>
            void Share.share({ message: exportText({ label, machineId }, entries, Date.now()) })
          }
          testID="connectionLog.export"
        />
      </ListSection>
      <ListSection testID="connectionLog.entries">
        {[...entries].reverse().map((entry, index) => (
          <ListRow
            key={`${entry.atMs}-${index}`}
            label={STATE[entry.state]}
            detail={at(entry.atMs, nowMs)}
            description={entry.detail}
          />
        ))}
      </ListSection>
    </Screen>
  );
}
