import { StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { SPACE } from "../../ui/metrics";

/**
 * Every host the radio contacts, all outside Noli Mesh (the radio's privacy
 * disclosure). Store and privacy declarations are #3.
 */
export const RADIO_HOSTS: readonly { readonly host: string; readonly purpose: string }[] = [
  { host: "The station's stream host", purpose: "the audio, e.g. stream.nightride.fm" },
  { host: "*.api.radio-browser.info", purpose: "station search" },
  {
    host: "stream.nightride.fm, media01.gamingnow.net",
    purpose: "Icecast status: the track playing",
  },
  { host: "itunes.apple.com, musicbrainz.org", purpose: "artist links for the track playing" },
];

export const DISCLOSURE_TEXT =
  "The radio connects from this phone directly to these hosts, outside Noli Mesh. " +
  "Requests carry no cookies or credentials, and nothing about your threads or machines is sent. " +
  "Nothing is contacted while the radio is off.";

/** The hosts and what is sent to them, shown before the radio is first turned on. */
export function RadioDisclosure({ testID }: { readonly testID?: string }) {
  return (
    <View style={styles.list} testID={testID}>
      <AppText variant="footnote" tone="muted">
        {DISCLOSURE_TEXT}
      </AppText>
      {RADIO_HOSTS.map((item) => (
        <View key={item.host} style={styles.item}>
          <AppText variant="footnote" mono weight="semibold">
            {item.host}
          </AppText>
          <AppText variant="footnote" tone="muted">
            {item.purpose}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: SPACE.sm },
  item: { gap: 2 },
});
