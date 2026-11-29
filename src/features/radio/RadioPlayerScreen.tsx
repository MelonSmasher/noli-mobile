import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { Linking, StyleSheet, Switch, View } from "react-native";

import { useRouteVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SheetScreen } from "../../ui/Screen";
import { SearchField } from "../../ui/SearchField";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { BrailleTrace } from "./BrailleTrace";
import type { RadioController, RadioSnapshot } from "./controller";
import { RadioDisclosure } from "./Disclosure";
import { statusLabel, useRadio, useTrace } from "./hooks";
import { isDictationRecording, setDictationRecording } from "./recording-signal";
import { RadioButton } from "./RadioIcon";
import { pickerStations, sameStation, type Station } from "./stations";
import { freshnessLabel } from "./trace";
import { useStationSearch } from "./useStationSearch";
import { VolumeSlider } from "./VolumeSlider";
import { FULL_TRACE } from "./waveform";

function openExternal(url: string) {
  Linking.openURL(url).catch((error: unknown) => console.warn("Could not open link", error));
}

function NowPlaying({
  snapshot,
  visible,
}: {
  readonly snapshot: RadioSnapshot;
  readonly visible: boolean;
}) {
  const { colors } = useTheme();
  const frame = useTrace("full", visible);
  const live = snapshot.status === "live";
  const late = live && frame.state.freshness === "stale";
  const untapped = live && frame.state.freshness === "unavailable";
  const detail = live ? freshnessLabel(frame.state) : "";
  const { credit, artistUrl, station } = snapshot;
  return (
    <Card testID="radio.nowPlaying">
      <View style={styles.nowPlaying}>
        <AppText variant="headline" weight="heavy" numberOfLines={1}>
          {station.name}
        </AppText>
        <AppText variant="footnote" tone="muted" numberOfLines={1}>
          {[station.provider, station.description].filter(Boolean).join(" · ")}
        </AppText>
        <View style={styles.wave} testID="radio.wave">
          {late || untapped ? (
            <AppText mono weight="semibold" tone="accent" aria-hidden testID="radio.wave.label">
              {late ? "LATE" : "LIVE"}
            </AppText>
          ) : (
            <BrailleTrace
              layers={frame.layers}
              columns={FULL_TRACE.columns}
              rows={FULL_TRACE.rows}
              rowHeight={14}
              color={colors.accent}
              testID="radio.trace"
            />
          )}
        </View>
        <View style={styles.credit} accessibilityLiveRegion="polite" testID="radio.status">
          {detail ? (
            <AppText variant="footnote" tone="muted" numberOfLines={1}>
              {detail}
            </AppText>
          ) : credit.title || credit.artist ? (
            <>
              {credit.artist ? (
                artistUrl ? (
                  <Touchable
                    accessibilityRole="link"
                    accessibilityLabel={`${credit.artist}, open artist page`}
                    onPress={() => openExternal(artistUrl)}
                    testID="radio.artist"
                  >
                    <AppText variant="footnote" tone="accent" weight="semibold" numberOfLines={1}>
                      {credit.artist} ↗
                    </AppText>
                  </Touchable>
                ) : (
                  <AppText variant="footnote" weight="semibold" numberOfLines={1}>
                    {credit.artist}
                  </AppText>
                )
              ) : null}
              {credit.artist && credit.title ? (
                <AppText variant="footnote" tone="muted">
                  —
                </AppText>
              ) : null}
              <AppText variant="footnote" numberOfLines={1} style={styles.shrink}>
                {credit.title}
              </AppText>
            </>
          ) : (
            <AppText variant="footnote" tone="muted" numberOfLines={1}>
              {statusLabel(snapshot.status)}
            </AppText>
          )}
        </View>
      </View>
    </Card>
  );
}

function Transport({
  snapshot,
  radio,
}: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
}) {
  const { station, settings, status } = snapshot;
  const playing = status === "live" || status === "connecting";
  const favorite = settings.favorites.some((item) => sameStation(item, station));
  return (
    <View style={styles.transport}>
      <RadioButton
        icon={playing ? "pause" : "play"}
        accessibilityLabel={playing ? "Pause radio" : "Play radio"}
        onPress={() => radio.toggle()}
        size={24}
        testID="radio.toggle"
      />
      <RadioButton
        icon="next"
        accessibilityLabel="Next station"
        onPress={() => radio.next()}
        testID="radio.next"
      />
      <RadioButton
        icon="stop"
        accessibilityLabel="Stop radio"
        onPress={() => radio.stop()}
        testID="radio.stop"
      />
      <RadioButton
        icon={favorite ? "favorited" : "favorite"}
        accessibilityLabel={`Favourite station: ${station.name}`}
        selected={favorite}
        onPress={() => radio.favorite(station)}
        testID="radio.favorite"
      />
      {station.homepage ? (
        <RadioButton
          icon="link"
          accessibilityLabel="Visit station website"
          onPress={() => openExternal(station.homepage!)}
          testID="radio.homepage"
        />
      ) : null}
    </View>
  );
}

function Volume({
  snapshot,
  radio,
}: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
}) {
  const { volume } = snapshot.settings;
  return (
    <View style={styles.volume}>
      <RadioButton
        icon={volume ? "sound" : "mute"}
        accessibilityLabel={volume ? "Mute radio" : "Unmute radio"}
        onPress={() => radio.mute()}
        testID="radio.mute"
      />
      <VolumeSlider
        value={volume}
        onChange={(value) => radio.setVolume(value)}
        accessibilityLabel="Radio volume"
        testID="radio.volume"
      />
    </View>
  );
}

function StationRow({
  station,
  current,
  favorite,
  radio,
}: {
  readonly station: Station;
  readonly current: boolean;
  readonly favorite: boolean;
  readonly radio: RadioController;
}) {
  return (
    <View style={styles.station}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={`Play station: ${station.name}`}
        accessibilityState={{ selected: current }}
        onPress={() => (current ? radio.toggle() : radio.play(station))}
        style={styles.stationName}
        testID={`radio.station.${station.id}`}
      >
        <AppText
          tone={current ? "accent" : "text"}
          weight={current ? "semibold" : "regular"}
          numberOfLines={1}
        >
          {station.name}
        </AppText>
        {station.provider ? (
          <AppText variant="footnote" tone="muted" numberOfLines={1}>
            {station.provider}
          </AppText>
        ) : null}
      </Touchable>
      <RadioButton
        icon={favorite ? "favorited" : "favorite"}
        accessibilityLabel={`Favourite station: ${station.name}`}
        selected={favorite}
        onPress={() => radio.favorite(station)}
        size={18}
      />
    </View>
  );
}

function Stations({
  snapshot,
  radio,
}: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
}) {
  const [query, setQuery] = useState("");
  const search = useStationSearch(query, snapshot.settings.enabled, radio.network);
  const { favorites } = snapshot.settings;
  const items = pickerStations(favorites, search.results, query);
  return (
    <View style={styles.stations}>
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Find a station…"
        accessibilityLabel="Find a station"
        busy={search.searching}
        testID="radio.search"
      />
      <ListSection testID="radio.stations">
        {items.map((station) => (
          <StationRow
            key={station.id}
            station={station}
            current={sameStation(station, snapshot.station)}
            favorite={favorites.some((item) => sameStation(item, station))}
            radio={radio}
          />
        ))}
      </ListSection>
      <AppText variant="footnote" tone="muted" accessibilityLiveRegion="polite">
        {search.searching
          ? "Searching stations…"
          : search.failed
            ? "Station search is unavailable. Presets still work."
            : items.length
              ? "Search powered by Radio Browser"
              : "No stations found."}
      </AppText>
    </View>
  );
}

/** Development builds: raise the dictation signal and break the tap without a microphone. */
function Diagnostics({
  snapshot,
  radio,
}: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
}) {
  const [recording, setRecording] = useState(isDictationRecording);
  return (
    <ListSection title="Development" testID="radio.diagnostics">
      <ListRow
        label="Simulate dictation (duck)"
        accessory={
          <Switch
            value={recording}
            onValueChange={(value) => {
              setRecording(value);
              setDictationRecording(value);
            }}
            accessibilityLabel="Simulate dictation"
            testID="radio.dev.dictation"
          />
        }
      />
      <ListRow
        label="Fail the PCM tap (next stream)"
        accessory={
          <Switch
            value={snapshot.tapFailureForced}
            onValueChange={(value) => radio.forceTapFailure(value)}
            accessibilityLabel="Fail the PCM tap"
            testID="radio.dev.failTap"
          />
        }
      />
    </ListSection>
  );
}

/**
 * The full player sheet: now playing with the braille
 * oscilloscope and credit, transport, volume, favourites, presets and Radio
 * Browser search. Until the radio is turned on it shows the hosts it would
 * contact and nothing else happens.
 */
export function RadioPlayerScreen() {
  const navigation = useNavigation();
  const [snapshot, radio] = useRadio();
  const visible = useRouteVisible();
  const { settings } = snapshot;
  return (
    <SheetScreen title="Radio" onClose={() => navigation.goBack()} testID="radio.sheet">
      {settings.enabled ? (
        <>
          <NowPlaying snapshot={snapshot} visible={visible} />
          {snapshot.status === "error" ? (
            <Notice
              tone="bad"
              title={statusLabel("error")}
              detail={snapshot.error ? `${snapshot.error} Tap to retry.` : "Tap to retry."}
              onPress={() => radio.play()}
              testID="radio.retry"
            />
          ) : null}
          <Transport snapshot={snapshot} radio={radio} />
          <Volume snapshot={snapshot} radio={radio} />
          <Stations snapshot={snapshot} radio={radio} />
          {radio.development ? <Diagnostics snapshot={snapshot} radio={radio} /> : null}
        </>
      ) : (
        <Card testID="radio.disclosure">
          <View style={styles.disclosure}>
            <AppText variant="headline" weight="heavy">
              Turn on the radio?
            </AppText>
            <RadioDisclosure />
            <Button label="Turn on radio" onPress={() => radio.enable()} testID="radio.enable" />
          </View>
        </Card>
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  nowPlaying: { gap: SPACE.xxs },
  wave: { height: 32, justifyContent: "center", marginVertical: SPACE.xs },
  credit: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs, minHeight: 19 },
  shrink: { flexShrink: 1 },
  transport: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  volume: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  stations: { gap: SPACE.sm },
  station: { flexDirection: "row", alignItems: "center", paddingLeft: SPACE.md },
  stationName: { flex: 1, paddingVertical: SPACE.sm, gap: 2 },
  disclosure: { gap: SPACE.md },
});
