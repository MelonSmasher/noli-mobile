import { msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

/**
 * The hosts the radio contacts, all outside Noli Mesh (the radio's privacy disclosure). The
 * outbound gates' RADIO_HOSTS (scripts/lib/outbound-hosts.ts) lists every host its code names.
 */
const RADIO_DESTINATIONS = [
  // The stream host is whichever the station uses; the component names it.
  { host: null, purpose: msg("The audio, for example stream.nightride.fm") },
  { host: "*.api.radio-browser.info", purpose: msg("Station search") },
  {
    host: "stream.nightride.fm, media01.gamingnow.net",
    purpose: msg("Icecast status: the track playing"),
  },
  { host: "itunes.apple.com, musicbrainz.org", purpose: msg("Artist links for the track playing") },
] as const;

/** The hosts and what is sent to them, shown before the radio is first turned on and in Labs. */
export function RadioDisclosure() {
  const gt = useGT();
  const m = useMessages();
  return (
    <View className="gap-2">
      <Text className="text-sm text-foreground-muted">
        {gt`The radio connects from this device directly to these hosts, outside Noli Mesh. Requests carry no cookies or credentials, and nothing about your threads or machines is sent. Nothing is contacted while the radio is off.`}
      </Text>
      {RADIO_DESTINATIONS.map((item) => {
        return (
          <View key={item.host ?? "stream"} className="gap-0.5">
            {item.host ? (
              <Text className="font-chrome-medium text-chrome-sm text-foreground">{item.host}</Text>
            ) : (
              <Text className="text-sm font-noli-semibold text-foreground">
                {gt`The station's stream host`}
              </Text>
            )}
            <Text className="text-sm text-foreground-muted">{m(item.purpose)}</Text>
          </View>
        );
      })}
    </View>
  );
}
