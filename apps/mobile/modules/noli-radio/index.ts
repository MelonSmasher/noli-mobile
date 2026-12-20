import { NativeModule, requireNativeModule } from "expo";

// The radio's playback engine, one native player per process, so it plays in the background and
// answers the lock screen, the media notification and headset buttons. iOS decodes its own HTTPS
// fetch into AVAudioEngine; Android runs Media3 ExoPlayer in a MediaSessionService. The visualizer
// taps the stream being played: there is never a second connection.

/** A station as the engine shows it (Now Playing, notification) and plays it. */
export interface NativeStation {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly provider?: string;
}

/**
 * `stopped`: nothing loaded. `connecting`: loading or rebuffering. `live`: playing. `paused`: held
 * (pause control, interruption, focus loss, headphones out). `error`: failed or did not start
 * within 15 s; `error` says why.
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
  /** Radio turned off: stop and forget the station and queue; remote controls start nothing. */
  disable(): void;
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
   * While dictation records or read aloud reads. Android stops managing audio focus so their
   * focus requests cannot pause the radio, which plays on at the ducked gain; iOS shares one session.
   * Released with `yieldFocus` when another app's audio took over meanwhile: Android pauses the
   * radio as that focus loss would have, rather than taking focus back from it.
   */
  setDictationHold(active: boolean, yieldFocus?: boolean): void;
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
