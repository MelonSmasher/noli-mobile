import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Linking, Pressable, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { SearchField } from "../../components/ui/SearchField";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SliderRow } from "../../components/ui/SliderRow";
import { Toast } from "../../components/ui/Toast";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { BrailleTrace } from "./BrailleTrace";
import type { RadioController, RadioSnapshot } from "./controller";
import { RadioDisclosure } from "./Disclosure";
import { statusLabel, useRadio, useTrace } from "./hooks";
import { RadioBoundary } from "./RadioBoundary";
import { isDictationRecording, setDictationRecording } from "./recording-signal";
import { pickerStations, sameStation, type Station } from "./stations";
import { freshnessLabel } from "./trace";
import { useStationSearch } from "./useStationSearch";
import { FULL_TRACE } from "./waveform";

function openExternal(url: string) {
  Linking.openURL(url).catch((error: unknown) => console.warn("Could not open link", error));
}

function NowPlaying(props: { readonly snapshot: RadioSnapshot; readonly visible: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const { themeVariables } = useAppearancePreferences();
  const frame = useTrace("full", props.visible);
  const { credit, artistUrl, station, status } = props.snapshot;
  const live = status === "live";
  const late = live && frame.state.freshness === "stale";
  const untapped = live && frame.state.freshness === "unavailable";
  const detail = live ? freshnessLabel(m, frame.state) : "";
  return (
    <View className="gap-1 rounded-sm border border-border-subtle bg-grouped-card px-4 py-3">
      <Text className="text-lg font-noli-semibold text-foreground" numberOfLines={1}>
        {station.name}
      </Text>
      <Text className="text-sm text-foreground-muted" numberOfLines={1}>
        {[station.provider, station.description].filter(Boolean).join(" · ")}
      </Text>
      <View className="my-2 h-8 justify-center">
        {late || untapped ? (
          <Text
            className="font-chrome-bold text-chrome text-instrument-lit"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {late ? gt`LATE` : gt`LIVE`}
          </Text>
        ) : (
          <BrailleTrace
            layers={frame.layers}
            columns={FULL_TRACE.columns}
            rows={FULL_TRACE.rows}
            rowHeight={14}
            color={themeVariables["--color-instrument-lit"]}
          />
        )}
      </View>
      <View accessibilityLiveRegion="polite" className="min-h-5 flex-row items-center gap-1">
        {detail ? (
          <Text className="text-sm text-foreground-muted" numberOfLines={1}>
            {detail}
          </Text>
        ) : credit.title || credit.artist ? (
          <>
            {credit.artist ? (
              artistUrl ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={gt`${{ artist: credit.artist }}, open artist page`}
                  onPress={() => openExternal(artistUrl)}
                  className="active:opacity-60"
                >
                  <Text className="text-sm font-noli-semibold text-primary-text" numberOfLines={1}>
                    {credit.artist} ↗
                  </Text>
                </Pressable>
              ) : (
                <Text className="text-sm font-noli-semibold text-foreground" numberOfLines={1}>
                  {credit.artist}
                </Text>
              )
            ) : null}
            {credit.artist && credit.title ? (
              <Text className="text-sm text-foreground-muted">·</Text>
            ) : null}
            <Text className="shrink text-sm text-foreground" numberOfLines={1}>
              {credit.title}
            </Text>
          </>
        ) : (
          <Text className="text-sm text-foreground-muted" numberOfLines={1}>
            {statusLabel(m, status)}
          </Text>
        )}
      </View>
    </View>
  );
}

function Transport(props: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
  readonly onFavorite: (station: Station) => void;
}) {
  const gt = useGT();
  const { radio } = props;
  const { station, settings, status } = props.snapshot;
  const playing = status === "live" || status === "connecting";
  const favorite = settings.favorites.some((item) => sameStation(item, station));
  const homepage = station.homepage;
  return (
    <View className="flex-row items-center justify-between px-2">
      <IconButton
        icon={playing ? "pause.fill" : "play.fill"}
        accessibilityLabel={playing ? gt`Pause radio` : gt`Play radio`}
        variant="primary"
        onPress={() => radio.toggle()}
      />
      <IconButton
        icon="forward.end.fill"
        accessibilityLabel={gt`Next station`}
        onPress={() => radio.next()}
      />
      <IconButton
        icon="stop.fill"
        accessibilityLabel={gt`Stop radio`}
        onPress={() => radio.stop()}
      />
      <IconButton
        icon={favorite ? "star.fill" : "star"}
        accessibilityLabel={gt`Favourite station: ${{ station: station.name }}`}
        selected={favorite}
        onPress={() => props.onFavorite(station)}
      />
      {homepage ? (
        <IconButton
          icon="link"
          accessibilityLabel={gt`Visit station website`}
          onPress={() => openExternal(homepage)}
        />
      ) : null}
    </View>
  );
}

function StationRow(props: {
  readonly station: Station;
  readonly current: boolean;
  readonly favorite: boolean;
  readonly radio: RadioController;
  readonly onFavorite: (station: Station) => void;
}) {
  const gt = useGT();
  const { station, current, favorite, radio } = props;
  return (
    <View className="flex-row items-center">
      <View className="flex-1">
        <ListChoiceRow
          label={station.name}
          {...(station.provider ? { description: station.provider } : {})}
          selected={current}
          onPress={() => (current ? radio.toggle() : radio.play(station))}
        />
      </View>
      <IconButton
        icon={favorite ? "star.fill" : "star"}
        accessibilityLabel={gt`Favourite station: ${{ station: station.name }}`}
        selected={favorite}
        onPress={() => props.onFavorite(station)}
      />
    </View>
  );
}

function Stations(props: {
  readonly snapshot: RadioSnapshot;
  readonly radio: RadioController;
  readonly onFavorite: (station: Station) => void;
}) {
  const gt = useGT();
  const { snapshot, radio } = props;
  const inputRef = useRef<TextInputInstance | null>(null);
  const [query, setQuery] = useState("");
  const search = useStationSearch(query, snapshot.settings.enabled, radio.network);
  const { favorites } = snapshot.settings;
  const items = pickerStations(favorites, search.results, query);
  return (
    <View className="gap-3">
      <SearchField
        inputRef={inputRef}
        // Most visits play or pause; the keyboard waits until the field is tapped.
        autoFocus={false}
        value={query}
        onChangeText={setQuery}
        placeholder={gt`Find a station`}
        accessibilityLabel={gt`Find a station`}
        clearAccessibilityLabel={gt`Clear station search`}
      />
      <ListSection>
        {items.map((station) => (
          <StationRow
            key={station.id}
            station={station}
            current={sameStation(station, snapshot.station)}
            favorite={favorites.some((item) => sameStation(item, station))}
            radio={radio}
            onFavorite={props.onFavorite}
          />
        ))}
      </ListSection>
      <Text className="px-2 text-sm text-foreground-muted" accessibilityLiveRegion="polite">
        {search.searching
          ? gt`Searching stations…`
          : search.failed
            ? gt`Station search is unavailable. Presets still work.`
            : items.length
              ? gt`Search powered by Radio Browser`
              : gt`No stations found.`}
      </Text>
    </View>
  );
}

/** Development builds: raise the dictation signal and break the tap without a microphone. */
function Diagnostics(props: { readonly snapshot: RadioSnapshot; readonly radio: RadioController }) {
  const gt = useGT();
  const [recording, setRecording] = useState(isDictationRecording);
  return (
    <ListSection title={gt`Development`}>
      <SettingsSwitchRow
        icon="mic"
        label={gt`Simulate dictation (duck)`}
        value={recording}
        onValueChange={(value) => {
          setRecording(value);
          setDictationRecording(value);
        }}
      />
      <SettingsSwitchRow
        icon="exclamationmark.triangle"
        label={gt`Fail the PCM tap (next stream)`}
        value={props.snapshot.tapFailureForced}
        onValueChange={(value) => props.radio.forceTapFailure(value)}
      />
    </ListSection>
  );
}

function RadioPlayer() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [snapshot, radio] = useRadio();
  const visible = useIsFocused();
  const insets = useSafeAreaInsets();
  const { settings } = snapshot;
  // A star with no room left says so: the favourites are at 200, or the saved settings are full.
  const [fullNotices, setFullNotices] = useState(0);
  // A star that fits ends the notice, so it never claims there is no room after some was made.
  const favorite = (station: Station) => {
    const result = radio.favorite(station);
    if (result === "full") {
      // A star in the search results leaves the keyboard up, which would hide the toast.
      Keyboard.dismiss();
      setFullNotices((count) => count + 1);
    } else if (result !== null) setFullNotices(0);
  };
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- dismisses the favourites-full toast after a short delay
  useEffect(() => {
    if (fullNotices === 0) return;
    const timer = setTimeout(() => setFullNotices(0), 3500);
    return () => clearTimeout(timer);
  }, [fullNotices]);
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Radio`} onClose={() => navigation.goBack()} />
      {/* The station search can hold focus; a tap on a control still lands on the control. */}
      <SheetScrollView
        contentContainerClassName="gap-4 px-4 pt-2"
        keyboardShouldPersistTaps="handled"
      >
        {settings.enabled ? (
          <>
            <NowPlaying snapshot={snapshot} visible={visible} />
            {snapshot.status === "error" ? (
              <ListSection>
                <ListRow
                  icon="arrow.clockwise"
                  label={statusLabel(m, "error")}
                  description={gt`Tap to retry.`}
                  onPress={() => radio.play()}
                />
              </ListSection>
            ) : null}
            <Transport snapshot={snapshot} radio={radio} onFavorite={favorite} />
            <ListSection>
              <SliderRow
                icon={settings.volume ? "speaker.wave.2" : "speaker.slash"}
                label={gt`Volume`}
                valueLabel={String(settings.volume)}
                min={0}
                max={100}
                step={1}
                value={settings.volume}
                onChange={(value) => radio.setVolume(Math.round(value))}
              />
            </ListSection>
            <Stations snapshot={snapshot} radio={radio} onFavorite={favorite} />
            {radio.development ? <Diagnostics snapshot={snapshot} radio={radio} /> : null}
          </>
        ) : (
          <View className="gap-4 rounded-sm border border-border-subtle bg-grouped-card p-4">
            <Text className="text-lg font-noli-semibold text-foreground">
              {gt`Turn on the radio?`}
            </Text>
            <RadioDisclosure />
            <Button label={gt`Turn on radio`} onPress={() => radio.enable()} />
          </View>
        )}
      </SheetScrollView>
      {fullNotices > 0 ? (
        <View
          // A new key per refusal, so a repeated one is announced again.
          key={fullNotices}
          pointerEvents="none"
          className="absolute inset-x-6 z-50"
          style={{ bottom: insets.bottom + 12 }}
        >
          <Toast tone="warning" message={gt`Favourites are full. Remove some to make room.`} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The player sheet: now playing with the braille oscilloscope and credit, transport, volume,
 * favourites, presets and Radio Browser search. Until the radio is turned on it shows the hosts it
 * would contact, and nothing else happens.
 */
export function RadioSheet() {
  return (
    <RadioBoundary>
      <RadioPlayer />
    </RadioBoundary>
  );
}
