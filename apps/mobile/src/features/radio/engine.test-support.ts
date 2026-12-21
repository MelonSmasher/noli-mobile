import type {
  NativeSamples,
  NativeState,
  NativeStateReason,
  NativeStation,
} from "../../../modules/noli-radio";
import type { RadioEngine } from "./controller";

type Listener = (event: NativeState & { readonly reason: NativeStateReason }) => void;

/**
 * The native engine's contract as a recording fake: controls are logged and
 * `emit` plays the part of the native side (state changes, remote commands).
 */
export class FakeEngine implements RadioEngine {
  readonly calls: string[] = [];
  readonly gains: number[] = [];
  queue: readonly NativeStation[] = [];
  track: { title: string | null; artist: string | null } = { title: null, artist: null };
  sampling = false;
  samples: NativeSamples | null = null;
  diagnostics = { heartbeat: false, failTap: false };
  current: NativeState = { status: "stopped", station: null, error: null, tapError: null };
  private readonly listeners = new Set<Listener>();

  play(station: NativeStation, queue: readonly NativeStation[], gain: number): void {
    this.calls.push(`play:${station.id}`);
    this.queue = queue;
    this.gains.push(gain);
    this.emit({ status: "connecting", station, error: null, tapError: null }, "play");
  }
  pause(): void {
    this.calls.push("pause");
    this.emit({ ...this.current, status: "paused" }, "pause");
  }
  resume(): void {
    this.calls.push("resume");
    this.emit({ ...this.current, status: "connecting" }, "play");
  }
  stop(): void {
    this.calls.push("stop");
    this.emit({ ...this.current, status: "stopped" }, "stop");
  }

  disable(): void {
    this.calls.push("disable");
    this.queue = [];
    this.emit({ ...this.current, status: "stopped", station: null }, "stop");
  }
  setQueue(queue: readonly NativeStation[]): void {
    this.queue = queue;
  }
  setGain(gain: number): void {
    this.gains.push(gain);
  }
  setTrack(title: string | null, artist: string | null): void {
    this.track = { title, artist };
  }
  setSampling(enabled: boolean): void {
    this.sampling = enabled;
  }
  readSamples(): NativeSamples | null {
    return this.samples;
  }
  state(): NativeState {
    return this.current;
  }
  readonly holds: boolean[] = [];
  /** Each hold call that yielded to another app's audio (its index in `holds`). */
  readonly yields: number[] = [];
  /** Whether each hold call asked the radio to watch for another app taking focus. */
  readonly watches: boolean[] = [];
  setDictationHold(active: boolean, yieldFocus?: boolean, watchFocus?: boolean): void {
    if (yieldFocus) this.yields.push(this.holds.length);
    this.holds.push(active);
    this.watches.push(watchFocus === true);
  }
  setDiagnostics(heartbeat: boolean, failTap: boolean): void {
    this.diagnostics = { heartbeat, failTap };
  }
  addListener(_event: "onState", listener: Listener) {
    this.listeners.add(listener);
    return { remove: () => this.listeners.delete(listener) };
  }

  /** What the native side reports. */
  emit(state: NativeState, reason: NativeStateReason = "play"): void {
    this.current = state;
    for (const listener of Array.from(this.listeners)) listener({ ...state, reason });
  }

  /** A lock-screen Next, as the native side handles it: the station after the current one in its queue. */
  remoteNext(): void {
    const current = this.current.station;
    const index = current
      ? this.queue.findIndex((item) => item.id === current.id || item.url === current.url)
      : -1;
    const station = this.queue[(index + 1) % this.queue.length]!;
    this.emit({ status: "connecting", station, error: null, tapError: null }, "remote");
  }

  /** The current stream starts playing. */
  live(): void {
    this.emit({ ...this.current, status: "live" }, "play");
  }
}
