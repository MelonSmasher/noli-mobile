import { useNavigation } from "@react-navigation/native";
import { Switch } from "react-native";

import { NoliIcon, NoliMark, type IconName } from "../../brand";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { Screen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { useDeviceSettings } from "./device-settings";
import { deviceSettings } from "./device-settings-native";

/** A Settings row's leading glyph: desktop's icon for the same page (settings-sections.ts). */
export function SettingsIcon({ name }: { readonly name: IconName }) {
  const { colors } = useTheme();
  return <NoliIcon name={name} size={20} color={colors.text} />;
}

/**
 * Settings, the sheet Home's Settings button opens (T3 SettingsSheet),
 * laid out as T3's index (SettingsRouteScreen 120-220): titled grouped
 * sections of rows, each with its leading icon. Every value here is this
 * device's own; server configuration stays on desktop.
 * Notifications stays hidden until a push relay is chosen.
 */
export function SettingsScreen() {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const settings = useDeviceSettings(deviceSettings);
  return (
    <Screen testID="settings.screen">
      <ListSection title="Connections">
        <ListRow
          leading={<SettingsIcon name="server" />}
          label="Machines & Noli Mesh"
          onPress={() => navigation.navigate("Settings", { screen: "Machines" })}
          testID="settings.machines"
        />
      </ListSection>
      <ListSection title="This phone">
        <ListRow
          leading={<SettingsIcon name="palette" />}
          label="Appearance"
          onPress={() => navigation.navigate("Settings", { screen: "Appearance" })}
          testID="settings.appearance"
        />
        <ListRow
          leading={<SettingsIcon name="phone" />}
          label="Haptics"
          accessory={
            <Switch
              value={settings.haptics}
              onValueChange={(haptics) => deviceSettings.set({ haptics })}
              trackColor={{ true: colors.accent, false: colors.border }}
              accessibilityLabel="Haptics"
              testID="settings.haptics"
            />
          }
        />
        <ListRow
          leading={<SettingsIcon name="chat" />}
          label="Voice"
          onPress={() => navigation.navigate("Settings", { screen: "Voice" })}
          testID="settings.voice"
        />
        <ListRow
          leading={<SettingsIcon name="radio" />}
          label="Radio"
          onPress={() => navigation.navigate("Settings", { screen: "Radio" })}
          testID="settings.radio"
        />
      </ListSection>
      <ListSection title="Projects & threads">
        <ListRow
          leading={<SettingsIcon name="tasks" />}
          label="Tasks"
          onPress={() => navigation.navigate("Settings", { screen: "TaskProjects" })}
          testID="settings.tasks"
        />
        <ListRow
          leading={<SettingsIcon name="archive" />}
          label="Archived threads"
          onPress={() => navigation.navigate("Settings", { screen: "ArchivedThreads" })}
          testID="settings.archived"
        />
      </ListSection>
      <ListSection title="Privacy & storage">
        <ListRow
          leading={<SettingsIcon name="shield" />}
          label="Privacy"
          onPress={() => navigation.navigate("Settings", { screen: "Privacy" })}
          testID="settings.privacy"
        />
        <ListRow
          leading={<SettingsIcon name="hard-drive" />}
          label="Storage & cache"
          onPress={() => navigation.navigate("Settings", { screen: "Storage" })}
          testID="settings.storage"
        />
      </ListSection>
      <ListSection title="App">
        <ListRow
          leading={<SettingsIcon name="chart" />}
          label="Metrics"
          onPress={() => navigation.navigate("Settings", { screen: "Metrics" })}
          testID="settings.metrics"
        />
        <ListRow
          leading={<NoliMark working={false} height={16} background={colors.groupedSection} />}
          label="About Noli"
          onPress={() => navigation.navigate("Settings", { screen: "About" })}
          testID="settings.about"
        />
      </ListSection>
    </Screen>
  );
}
