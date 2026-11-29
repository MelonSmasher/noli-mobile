import { useNavigation } from "@react-navigation/native";

import { EXTRA_ROUTES, type ExtraRoute } from "../navigation/extensions";
import { ListRow } from "../ui/ListRow";

/** Settings, Machines & Noli Mesh and each machine live in src/features/settings. */
export { ConnectionLogScreen } from "../features/settings/ConnectionLogScreen";
export { MachineScreen } from "../features/settings/MachineScreen";
export { MachinesScreen } from "../features/settings/MachinesScreen";
export { SettingsScreen } from "../features/settings/SettingsScreen";
export { StorageScreen } from "../features/settings/StorageScreen";

export { MetricsScreen } from "../features/metrics/MetricsScreen";

export { TaskProjectsScreen } from "../features/tasks/screens/TaskProjectsScreen";

export { PrivacyScreen } from "../features/privacy/PrivacyScreen";

export { ArchivedThreadsScreen } from "../features/inbox/ArchivedThreadsScreen";

/** Extra routes registered by other features (navigation/extensions), listed under About. */
export function ExtraRouteRows() {
  const navigation = useNavigation();
  const registered: Readonly<Record<string, ExtraRoute>> = EXTRA_ROUTES;
  return Object.entries(registered)
    .filter(([, route]) => route.enabled !== false)
    .map(([name, route]) => (
      <ListRow
        key={name}
        label={route.title}
        onPress={() =>
          // Every key of EXTRA_ROUTES is a Settings stack route (navigation/index).
          navigation.navigate("Settings", { screen: name as keyof typeof EXTRA_ROUTES })
        }
        testID={`about.extra.${name}`}
      />
    ));
}
