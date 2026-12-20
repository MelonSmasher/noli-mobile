import type { RadioNetwork } from "./core";

import type {
  NativeSamples,
  NativeState,
  NativeStateReason,
  NativeStation,
  NativeStatus,
} from "../../../modules/noli-radio";
import { artistHost, artistLink, type ArtistCache } from "./artists";
import { GainFader, outputGain, type FadeClock } from "./ducking";
import { fetchTrack, NO_CREDIT, NOW_PLAYING_POLL_MS, type TrackCredit } from "./now-playing";
import { isRadioDucked, isRadioWatchingFocus, subscribeRadioDuck } from "./duck-signal";
import type { RadioSettings, SettingsStore } from "./settings";
import {
  cleanStation,
  MAX_FAVORITES,
  nextStation,
  sameStation,
  stationQueue,
  toggleFavorite,
  type Station,
} from "./stations";

export type RadioStatus = NativeStatus;

/** The native engine as the controller drives it (`modules/noli-radio`). */
export interface RadioEngine {
  play(station: NativeStation, queue: readonly NativeStation[], gain: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  /** Stops and forgets the station and queue, so no remote control can start a stream. */
  disable(): void;
  setQueue(queue: readonly NativeStation[]): void;
  setGain(gain: number): void;
  setTrack(title: string | null, artist: string | null): void;
  setSampling(enabled: boolean): void;
  readSamples(count: number): NativeSamples | null;
  state(): NativeState;
  setDiagnostics(heartbeat: boolean, failTap: boolean): void;
  /**
   * The radio is ducked for dictation or read aloud: keep playing (at the ducked gain) through
   * their audio focus requests instead of pausing for them.
   */
  setDictationHold(active: boolean, yieldFocus?: boolean, watchFocus?: boolean): void;
  addListener(
    event: "onState",
    listener: (event: NativeState & { readonly reason: NativeStateReason }) => void,
  ): { remove(): void };
}

export interface RadioSnapshot {
  readonly settings: RadioSettings;
  readonly status: RadioStatus;
  /** The station playing, or the one Play starts. */
  readonly station: Station;
  /** Why the stream stopped, while `status` is `error`. */
  readonly error: string | null;
  /** Why the oscilloscope has no PCM for this stream (shown as `LIVE`), or null. */
  readonly tapError: string | null;
  readonly credit: TrackCredit;
  /** A profile link for `credit.artist`, when exactly one artist matched. */
  readonly artistUrl: string | null;
  /** Dictation is recording or read aloud is reading, and the output is ducked. */
  readonly ducked: boolean;
  /** Development builds: the tap is being forced to fail. */
  readonly tapFailureForced: boolean;
}

export interface RadioDependencies {
  readonly settings: SettingsStore;
  readonly artists: ArtistCache;
  readonly network: RadioNetwork;
  /** Called once, the first time the radio is enabled (never while it is off). */
  readonly engine: () => RadioEngine;
  readonly clock: FadeClock;
  /** Whether the app is in the foreground: artist links are only looked up then. */
  readonly appActive: () => boolean;
  /** Development builds log a playback heartbeat and may force the tap to fail. */
  readonly development: boolean;
}

function nativeStation(station: Station): NativeStation {
  return {
    id: station.id,
    name: station.name,
    url: station.url,
    ...(station.provider ? { provider: station.provider } : {}),
  };
}

/**
 * The radio's state and controls: settings, the native engine, Now Playing
 * metadata and ducking for dictation and read aloud. React reads it through `subscribe` and
 * `getSnapshot`. Nothing touches the network or the audio session until the
 * radio is enabled.
 */
export class RadioController {
  private snapshot: RadioSnapshot;
  private readonly listeners = new Set<() => void>();
  private engineInstance: RadioEngine | null = null;
  private engineSubscription: { remove(): void } | null = null;
  private readonly fader: GainFader;
  private lastVolume: number;
  private metadata: AbortController | null = null;
  private metadataTimer: unknown = null;
  private metadataStation: Station | null = null;
  private readonly unsubscribeDuck: () => void;
  /** The hold watches for another app taking focus (dictation, the system voice). */
  private watchFocus = isRadioWatchingFocus();

  constructor(private readonly deps: RadioDependencies) {
    const settings = deps.settings.get();
    const ducked = isRadioDucked();
    this.snapshot = {
      settings,
      status: "stopped",
      station: settings.station,
      error: null,
      tapError: null,
      credit: NO_CREDIT,
      artistUrl: null,
      ducked,
      tapFailureForced: false,
    };
    this.lastVolume = settings.volume || 25;
    this.fader = new GainFader(
      outputGain(settings.volume, ducked),
      (gain) => this.engineInstance?.setGain(gain),
      deps.clock,
    );
    this.unsubscribeDuck = subscribeRadioDuck((ducked, yieldFocus, watchFocus) =>
      this.setDucked(ducked, yieldFocus, watchFocus),
    );
    if (settings.enabled) this.attach();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): RadioSnapshot => this.snapshot;

  /** Station search and metadata requests go through this. */
  get network(): RadioNetwork {
    return this.deps.network;
  }

  get development(): boolean {
    return this.deps.development;
  }

  /** Turns the radio on, recording that the host disclosure was accepted. */
  enable(): void {
    this.updateSettings({ enabled: true, disclosureAccepted: true });
    this.attach();
  }

  /** Turns the radio off: playback stops and no radio host is contacted again. */
  disable(): void {
    if (this.engineInstance) this.engineInstance.disable();
    this.stopMetadata();
    this.updateSettings({ enabled: false });
    this.set({ status: "stopped", error: null, credit: NO_CREDIT, artistUrl: null });
  }

  play(station: Station = this.snapshot.station): void {
    const engine = this.engineInstance;
    const clean = cleanStation(station);
    if (!engine || !clean) return;
    const settings = this.updateSettings({ station: clean });
    this.stopMetadata();
    this.set({ station: clean, credit: NO_CREDIT, artistUrl: null, error: null });
    engine.play(
      nativeStation(clean),
      stationQueue(settings.favorites, clean).map(nativeStation),
      this.fader.gain,
    );
  }

  /** Play/pause: pauses a live or connecting stream, resumes a paused one, else starts the station. */
  toggle(): void {
    const { status } = this.snapshot;
    if (status === "live" || status === "connecting") this.engineInstance?.pause();
    else if (status === "paused") this.engineInstance?.resume();
    else this.play();
  }

  stop(): void {
    this.engineInstance?.stop();
  }

  next(): void {
    this.play(nextStation(this.snapshot.settings.favorites, this.snapshot.station));
  }

  setVolume(value: number): void {
    const { volume } = this.updateSettings({
      volume: Math.round(Math.max(0, Math.min(100, value))),
    });
    this.fader.set(outputGain(volume, this.snapshot.ducked));
  }

  mute(): void {
    const { volume } = this.snapshot.settings;
    if (volume) {
      this.lastVolume = volume;
      this.setVolume(0);
    } else this.setVolume(this.lastVolume);
  }

  /**
   * Adds `station` to the favourites, or removes it. "full" when there was no room for it: the
   * list is at its 200, or the saved settings would pass their budget.
   */
  favorite(station: Station): "added" | "removed" | "full" | null {
    const clean = cleanStation(station);
    if (!clean) return null;
    const was = this.snapshot.settings.favorites.some((item) => sameStation(item, clean));
    // At the limit an addition changes nothing, so nothing is rewritten.
    if (!was && this.snapshot.settings.favorites.length >= MAX_FAVORITES) return "full";
    const { favorites } = this.updateSettings({
      favorites: toggleFavorite(this.snapshot.settings.favorites, clean),
    });
    // What was kept, which a full settings budget may have refused.
    this.engineInstance?.setQueue(
      stationQueue(favorites, this.snapshot.station).map(nativeStation),
    );
    if (was) return "removed";
    return favorites.some((item) => sameStation(item, clean)) ? "added" : "full";
  }

  clearFavorites(): void {
    this.updateSettings({ favorites: [] });
    this.engineInstance?.setQueue(stationQueue([], this.snapshot.station).map(nativeStation));
  }

  /** Forgets cached artist links. */
  clearCache(): void {
    this.deps.artists.clear();
  }

  /** The oscilloscope is on screen: the tap copies PCM only then. */
  setSampling(enabled: boolean): void {
    this.engineInstance?.setSampling(enabled);
  }

  readSamples(count: number): NativeSamples | null {
    return this.engineInstance?.readSamples(count) ?? null;
  }

  /** Development builds: forces the next stream's tap to fail (shows `LIVE`). */
  forceTapFailure(fail: boolean): void {
    if (!this.deps.development) return;
    this.engineInstance?.setDiagnostics(true, fail);
    this.set({ tapFailureForced: fail });
  }

  /** Re-runs the metadata poll, e.g. when the app returns to the foreground. */
  refreshMetadata(): void {
    if (this.snapshot.status === "live") this.startMetadata(true);
  }

  dispose(): void {
    this.unsubscribeDuck();
    this.engineInstance?.setDictationHold(false);
    this.fader.cancel();
    this.stopMetadata();
    this.engineSubscription?.remove();
    this.listeners.clear();
  }

  private attach(): void {
    if (this.engineInstance) return;
    let engine: RadioEngine;
    try {
      engine = this.deps.engine();
    } catch (error) {
      // A dev client without the module, or a lost native context: Radio stays silent.
      console.warn("The radio engine could not load", error);
      return;
    }
    this.engineInstance = engine;
    if (this.deps.development) engine.setDiagnostics(true, false);
    // Reconciled both ways: a player that outlived a reload mid-duck may still be held, and
    // still be playing at the ducked gain.
    engine.setDictationHold(this.snapshot.ducked, false, this.snapshot.ducked && this.watchFocus);
    engine.setGain(this.fader.gain);
    this.engineSubscription = engine.addListener("onState", (event) => this.onEngine(event));
    // A JavaScript reload finds the process's player as it was.
    this.onEngine(engine.state());
  }

  private onEngine(state: NativeState): void {
    const settings = this.snapshot.settings;
    if (!settings.enabled && (state.status === "live" || state.status === "connecting")) {
      // A late event or a remote control while Radio is off: nothing plays or polls.
      this.engineInstance?.disable();
      return;
    }
    let station = this.snapshot.station;
    if (state.station && !sameStation(state.station as Station, station)) {
      // Remote Next (or a reload) moved to another station of the queue.
      station =
        stationQueue(settings.favorites, station).find((item) =>
          sameStation(item, state.station as Station),
        ) ??
        cleanStation(state.station) ??
        station;
      this.updateSettings({ station });
      // Next walks favourites, presets, then the current station: a station
      // the engine moved to rebuilds the queue around it, as play() does.
      this.engineInstance?.setQueue(stationQueue(settings.favorites, station).map(nativeStation));
    }
    const changedStation = station !== this.snapshot.station;
    this.set({
      status: state.status,
      station,
      error: state.status === "error" ? state.error : null,
      tapError: state.tapError,
      ...(changedStation ? { credit: NO_CREDIT, artistUrl: null } : {}),
    });
    if (state.status === "live") this.startMetadata(changedStation);
    else if (state.status !== "connecting") this.stopMetadata();
  }

  /**
   * Dictation or read aloud started or ended. The hold keeps Android's player from pausing when
   * their audio takes focus, so the radio plays on underneath at the ducked gain. A release that
   * yields (another app's audio paused read aloud) leaves the radio paused instead of taking focus.
   */
  private setDucked(ducked: boolean, yieldFocus = false, watchFocus = false): void {
    this.watchFocus = watchFocus;
    this.engineInstance?.setDictationHold(ducked, yieldFocus, watchFocus);
    // Only the watch (or a yield) changed: the gain and what React shows stay as they are.
    if (ducked === this.snapshot.ducked) return;
    this.set({ ducked });
    // Ducking drops at once; recovery fades back over 3 s. iOS plays on through a yield.
    this.fader.set(outputGain(this.snapshot.settings.volume, ducked), !ducked);
  }

  private startMetadata(restart: boolean): void {
    if (!this.snapshot.settings.enabled) return;
    const station = this.snapshot.station;
    if (!restart && this.metadata && this.metadataStation === station) return;
    this.stopMetadata();
    const controller = new AbortController();
    this.metadata = controller;
    this.metadataStation = station;
    const poll = async () => {
      try {
        const credit = await fetchTrack(station, controller.signal, this.deps.network);
        if (controller.signal.aborted || !credit) return;
        const changed =
          credit.artist !== this.snapshot.credit.artist ||
          credit.title !== this.snapshot.credit.title;
        if (changed) {
          this.set({ credit, artistUrl: null });
          this.engineInstance?.setTrack(credit.title || null, credit.artist || null);
        }
        // Artist links are for the player sheet; in the background only the
        // lock-screen track line is refreshed.
        if (credit.artist && this.deps.appActive() && (changed || !this.snapshot.artistUrl)) {
          const href = await artistLink(
            credit.artist,
            controller.signal,
            this.deps.artists,
            artistHost(this.deps.network, this.deps.artists),
          );
          if (!controller.signal.aborted && this.snapshot.credit.artist === credit.artist) {
            this.set({ artistUrl: href });
          }
        }
      } catch {
        // Metadata is optional; playback stays authoritative.
      }
    };
    const loop = () => {
      void poll();
      this.metadataTimer = this.deps.clock.setTimeout(loop, NOW_PLAYING_POLL_MS);
    };
    loop();
  }

  private stopMetadata(): void {
    this.metadata?.abort();
    this.metadata = null;
    this.metadataStation = null;
    if (this.metadataTimer !== null) this.deps.clock.clearTimeout(this.metadataTimer);
    this.metadataTimer = null;
  }

  private updateSettings(change: Partial<RadioSettings>): RadioSettings {
    const settings = this.deps.settings.update(change);
    this.set({ settings });
    return settings;
  }

  private set(change: Partial<RadioSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of Array.from(this.listeners)) listener();
  }
}
