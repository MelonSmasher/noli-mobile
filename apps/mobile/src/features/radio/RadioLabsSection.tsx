import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { SliderRow } from "../../components/ui/SliderRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { RadioDisclosure } from "./Disclosure";
import { useRadio } from "./hooks";
import { RadioBoundary } from "./RadioBoundary";

function RadioLabsRows() {
  const gt = useGT();
  const navigation = useNavigation();
  const [snapshot, radio] = useRadio();
  const { settings } = snapshot;
  const favorites = settings.favorites.length;
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Radio`}>
        <SettingsSwitchRow
          icon="radio"
          label={gt`Radio`}
          subtitle={gt`Turning it on does not start playback. Saved on this device.`}
          value={settings.enabled}
          onValueChange={(value) => (value ? radio.enable() : radio.disable())}
        />
        {settings.enabled ? (
          <>
            <ListRow
              icon="play.fill"
              label={gt`Open the player`}
              onPress={() => navigation.navigate("RadioPlayer")}
            />
            <SliderRow
              icon="speaker.wave.2"
              label={gt`Volume`}
              valueLabel={String(settings.volume)}
              min={0}
              max={100}
              step={1}
              value={settings.volume}
              onChange={(value) => radio.setVolume(Math.round(value))}
            />
            <ListRow
              icon="star"
              label={gt`Clear favourites`}
              detail={String(favorites)}
              disabled={favorites === 0}
              onPress={() => radio.clearFavorites()}
            />
          </>
        ) : null}
      </SettingsSection>
      <View className="px-2">
        <Text className="pb-2 font-chrome-bold text-chrome-xs uppercase text-foreground-muted">
          {gt`Outside Noli Mesh`}
        </Text>
        <RadioDisclosure />
      </View>
    </View>
  );
}

/** Settings › Labs › Radio, as the desktop's Labs row: on or off, the player, volume, favourites. */
export function RadioLabsSection() {
  return (
    <RadioBoundary>
      <RadioLabsRows />
    </RadioBoundary>
  );
}
