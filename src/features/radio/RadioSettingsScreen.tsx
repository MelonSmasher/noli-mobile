import { useNavigation } from "@react-navigation/native";
import { StyleSheet, Switch, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Screen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { RadioDisclosure } from "./Disclosure";
import { useRadio } from "./hooks";
import { VolumeSlider } from "./VolumeSlider";

/**
 * Settings → Radio: turn it on or off, the volume playback starts at, clearing
 * favourites and cached artist links, and the hosts the radio contacts.
 */
export function RadioSettingsScreen() {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const [snapshot, radio] = useRadio();
  const { settings } = snapshot;
  const favorites = settings.favorites.length;
  return (
    <Screen testID="radioSettings.screen">
      <ListSection footer="Turning the radio on does not start playback.">
        <ListRow
          label="Radio"
          accessory={
            <Switch
              value={settings.enabled}
              onValueChange={(value) => (value ? radio.enable() : radio.disable())}
              trackColor={{ true: colors.accent, false: colors.border }}
              accessibilityLabel="Radio"
              testID="radioSettings.enabled"
            />
          }
          testID="radioSettings.enabledRow"
        />
        {settings.enabled ? (
          <ListRow
            label="Open player"
            onPress={() => navigation.navigate("RadioPlayer")}
            testID="radioSettings.player"
          />
        ) : null}
      </ListSection>
      <ListSection
        title="Volume"
        footer="The player's volume; dictation lowers it while recording without changing it."
      >
        <View style={styles.row}>
          <VolumeSlider
            value={settings.volume}
            onChange={(value) => radio.setVolume(value)}
            accessibilityLabel="Radio volume"
            testID="radioSettings.volume"
          />
          <AppText variant="footnote" tone="muted" mono style={styles.value}>
            {settings.volume}
          </AppText>
        </View>
      </ListSection>
      <ListSection>
        <ListRow
          label="Clear favourites"
          detail={String(favorites)}
          disabled={favorites === 0}
          onPress={favorites ? () => radio.clearFavorites() : undefined}
          testID="radioSettings.clearFavorites"
        />
        <ListRow
          label="Clear artist link cache"
          onPress={() => radio.clearCache()}
          testID="radioSettings.clearCache"
        />
      </ListSection>
      <ListSection title="Outside Noli Mesh">
        <View style={styles.disclosure}>
          <RadioDisclosure testID="radioSettings.disclosure" />
        </View>
      </ListSection>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md,
    minHeight: 49,
  },
  value: { minWidth: 28, textAlign: "right" },
  disclosure: { padding: SPACE.md },
});
