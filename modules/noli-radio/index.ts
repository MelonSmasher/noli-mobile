import { NativeModule, requireNativeModule } from "expo";

/**
 * The radio's playback engine: one player per process, owned
 * natively so it keeps playing in the background and answers the lock screen,
 * Control Center, the media notification and headset buttons.
 *
 * iOS: the radio's own HTTPS fetch, `AudioFileStream` and `AVAudioConverter`
 * decoding and an `AVAudioEngine` output (AVPlayer only for formats that
 * decoder cannot read, such as Ogg, which have no visualizer), `AVAudioSession`
 * category playback, `MPNowPlayingInfoCenter` and `MPRemoteCommandCenter`, PCM
 * from a tap on the engine's player node. Android: Media3
 * ExoPlayer in a `MediaSessionService` (media-playback foreground service and
 * notification), audio focus and becoming-noisy handling, PCM from a
 * `TeeAudioProcessor` in the audio sink. The tap reads the stream being
 * played: there is never a second connection.
 */

/** A station as the engine shows it (Now Playing, notification) and plays it. */
export interface NativeStation {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly provider?: string;
}

/**
 * - `stopped`: nothing loaded (the initial state, after Stop or a failure was cleared).
 * - `connecting`: loading or rebuffering.
 * - `live`: audio is playing.
 * - `paused`: the stream is held paused (pause control, interruption, focus loss, headphones out).
 * - `error`: the stream failed or did not start within 15 s; `error` says why.
 */
export type NativeStatus = "stopped" | "connecting" | "live" | "paused" | "error";

export interface NativeState {
  readonly status: NativeStatus;
  readonly station: NativeStation | null;
  readonly error: string | null;
  /** Why the PCM tap is unavailable for the current stream, or null. */
  readonly tapError: string | null;
}

export interface NativeSamples {
  /** Mono PCM in [-1, 1], oldest first, ending at the newest tapped sample. */
  readonly samples: number[];
  readonly rate: number;
  /** Milliseconds since the tap last delivered audio. */
  readonly ageMs: number;
}

/** Why the engine changed state; `remote` covers lock screen, notification and headset. */
export type NativeStateReason =
  | "play"
  | "pause"
  | "stop"
  | "remote"
  | "interruption"
  | "focus"
  | "noisy"
  | "buffering"
  | "failure"
  | "timeout";

export interface NativeRouteChange {
  /** Platform reason, e.g. `oldDeviceUnavailable`, `categoryChange`, `becomingNoisy`. */
  readonly reason: string;
  /** The output now in use, e.g. `Speaker`, `Headphones`, `BluetoothA2DPOutput`. */
  readonly output: string;
}

type NoliRadioEvents = {
  onState(event: NativeState & { readonly reason: NativeStateReason }): void;
  onRoute(event: NativeRouteChange): void;
};

declare class NoliRadioNativeModule extends NativeModule<NoliRadioEvents> {
  /** Starts `station` at output `gain` (0–1). `queue` is what remote Next walks. */
  play(station: NativeStation, queue: readonly NativeStation[], gain: number): void;
  /** Holds the stream paused; `resume` continues it (reconnecting after 30 s paused). */
  pause(): void;
  resume(): void;
  stop(): void;
  /** The station after the current one in the queue, as remote Next plays it. */
  next(): void;
  setQueue(queue: readonly NativeStation[]): void;
  /** Output gain 0–1. Only the player's gain: the system volume is untouched. */
  setGain(gain: number): void;
  /** Now Playing / notification track line; null clears it back to the station. */
  setTrack(title: string | null, artist: string | null): void;
  /** Copies PCM from the tap only while a trace is on screen. */
  setSampling(enabled: boolean): void;
  /** The newest `count` tapped samples, or null when none have arrived for this stream. */
  readSamples(count: number): NativeSamples | null;
  state(): NativeState;
  /**
   * Development builds only: `heartbeat` logs one line a second while playing
   * (`NoliRadio heartbeat`), `failTap` makes the next stream's tap fail.
   */
  setDiagnostics(heartbeat: boolean, failTap: boolean): void;
  /**
   * While dictation records. Android: the player stops
   * managing audio focus, so the speech recognizer's transient focus request
   * cannot pause it; it plays on at the gain JavaScript ducked it to, and
   * takes focus again when the hold ends. iOS: nothing to do (dictation
   * shares the app's audio session with the radio).
   */
  setDictationHold(active: boolean): void;
}

let module: NoliRadioNativeModule | null = null;

/**
 * The native module, resolved on first use. The radio calls this only once the
 * user has turned it on, so a launch with the radio off never loads the
 * player, its audio session observers or its remote commands.
 */
export function loadNoliRadio(): NoliRadioNativeModule {
  module ??= requireNativeModule<NoliRadioNativeModule>("NoliRadio");
  return module;
}
export type { NoliRadioNativeModule };
