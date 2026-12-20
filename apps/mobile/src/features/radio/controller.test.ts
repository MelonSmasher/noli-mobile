import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { RadioNetwork } from "./core";

import { FakeEngine } from "./engine.test-support";
import { fakeNetwork, json, memoryFile } from "./network.test-support";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import { DUCK_RECOVERY_MS } from "./ducking";
import { NOW_PLAYING_POLL_MS } from "./now-playing";
import {
  duckRadioWhileReading,
  isRadioDucked,
  readAloudDucks,
  setDictationRecording,
  setReadAloudReading,
  subscribeRadioDuck,
  yieldRadioToOtherAudio,
  setReadAloudTakesFocus,
} from "./duck-signal";
import { serializeSettings, SettingsStore, DEFAULT_SETTINGS, type RadioSettings } from "./settings";
import { MAX_FAVORITES, PRESETS, stationQueue, type Station } from "./stations";

const NIGHTRIDE = PRESETS[1]!;
const KEXP = PRESETS.find((item) => item.id === "kexp")!;

function setup(
  options: {
    settings?: Partial<RadioSettings>;
    network?: RadioNetwork & { requests: { url: string }[] };
    appActive?: boolean;
    engine?: FakeEngine;
  } = {},
) {
  const engine = options.engine ?? new FakeEngine();
  const file = memoryFile(serializeSettings({ ...DEFAULT_SETTINGS, ...options.settings }));
  const network = options.network ?? fakeNetwork(async () => json({}));
  const engines: FakeEngine[] = [];
  const radio = new RadioController({
    settings: new SettingsStore(file),
    artists: new ArtistCache(memoryFile()),
    network,
    engine: () => {
      engines.push(engine);
      return engine;
    },
    clock: {
      // The fake timers' clock (installed in beforeEach), never the wall clock.
      now: () => vi.getMockedSystemTime()?.getTime() ?? 0,
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    appActive: () => options.appActive ?? true,
    development: false,
  });
  return { radio, engine, engines, file, network };
}

beforeEach(() => vi.useFakeTimers({ now: 10_000_000 }));
/** Lets a release queued on a microtask reach the radio. */
const settle = () => Promise.resolve();

afterEach(async () => {
  setDictationRecording(false);
  setReadAloudReading(false);
  await settle();
  vi.useRealTimers();
});

describe("off until opened", () => {
  it("creates no engine and contacts nothing while disabled", async () => {
    const { radio, engines, network } = setup();
    radio.play();
    radio.toggle();
    radio.next();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(engines).toHaveLength(0);
    expect(network.requests).toHaveLength(0);
    expect(radio.getSnapshot().status).toBe("stopped");
  });

  it("enabling records the disclosure, persists, and does not start playback", () => {
    const { radio, engine, engines, file } = setup();
    radio.enable();
    expect(engines).toHaveLength(1);
    expect(engine.calls).toEqual([]);
    expect(JSON.parse(file.text!)).toMatchObject({ enabled: true, disclosureAccepted: true });
  });

  it("disabling stops playback and polling", async () => {
    const { radio, engine, network } = setup({ settings: { enabled: true } });
    radio.play(NIGHTRIDE);
    engine.live();
    await vi.advanceTimersByTimeAsync(0);
    const before = network.requests.length;
    radio.disable();
    expect(engine.calls).toContain("disable");
    expect(engine.queue).toEqual([]);
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS * 3);
    expect(network.requests).toHaveLength(before);
    expect(radio.getSnapshot().settings.enabled).toBe(false);
  });

  it("stops a stream a remote control starts while disabled, and polls nothing", async () => {
    const { radio, engine, network } = setup({ settings: { enabled: true } });
    radio.play(NIGHTRIDE);
    radio.disable();
    engine.calls.length = 0;
    // The lock screen or a media controller starts the engine behind the off radio.
    engine.live();
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS * 2);
    expect(engine.calls).toEqual(["disable"]);
    expect(network.requests).toHaveLength(0);
    expect(radio.getSnapshot().status).toBe("stopped");
  });
});

describe("playback", () => {
  it("plays the last station at the selected volume with the Next queue", () => {
    const { radio, engine } = setup({ settings: { enabled: true, station: KEXP, volume: 40 } });
    radio.toggle();
    expect(engine.calls).toEqual(["play:kexp"]);
    // Set when the engine attaches, then with the station.
    expect(engine.gains).toEqual([0.4, 0.4]);
    expect(engine.queue.map((item) => item.id)).toEqual(
      stationQueue([], KEXP).map((item) => item.id),
    );
    expect(radio.getSnapshot().status).toBe("connecting");
  });

  it("toggles pause and resume, and reports failures", () => {
    const { radio, engine } = setup({ settings: { enabled: true } });
    radio.play(NIGHTRIDE);
    engine.live();
    radio.toggle();
    expect(radio.getSnapshot().status).toBe("paused");
    radio.toggle();
    expect(engine.calls).toEqual(["play:nightride", "pause", "resume"]);
    engine.emit({ ...engine.current, status: "error", error: "HTTP 404" }, "failure");
    expect(radio.getSnapshot()).toMatchObject({ status: "error", error: "HTTP 404" });
    radio.toggle();
    expect(engine.calls.at(-1)).toBe("play:nightride");
  });

  it("Next follows favourites then presets and persists the station", () => {
    const { radio, engine, file } = setup({
      settings: { enabled: true, favorites: [KEXP], station: KEXP },
    });
    radio.next();
    expect(engine.calls).toEqual([`play:${PRESETS[0]!.id}`]);
    expect(JSON.parse(file.text!).station.id).toBe(PRESETS[0]!.id);
  });

  it("follows a remote Next and keeps the station's full record", () => {
    const { radio, engine, file } = setup({ settings: { enabled: true } });
    radio.play(PRESETS[0]!);
    engine.emit(
      {
        status: "connecting",
        station: { id: NIGHTRIDE.id, name: NIGHTRIDE.name, url: NIGHTRIDE.url },
        error: null,
        tapError: null,
      },
      "remote",
    );
    expect(radio.getSnapshot().station).toEqual(NIGHTRIDE);
    expect(JSON.parse(file.text!).station.homepage).toBe(NIGHTRIDE.homepage);
  });

  it("rebuilds the queue on remote Next: a searched station leaves it, presets cycle and wrap", () => {
    const searched = {
      id: "searched",
      name: "Searched",
      url: "https://radio.example/searched.mp3",
      provider: "Radio Browser",
    };
    const { radio, engine } = setup({ settings: { enabled: true } });
    radio.play(searched);
    expect(engine.queue.map((item) => item.id)).toEqual([
      ...PRESETS.map((item) => item.id),
      "searched",
    ]);
    // From the searched station, Next wraps to the first preset; from there
    // on the queue is the presets alone (desktop's order around the current one).
    const visited: string[] = [];
    for (let step = 0; step < PRESETS.length + 1; step++) {
      engine.remoteNext();
      visited.push(radio.getSnapshot().station.id);
    }
    expect(visited).toEqual([...PRESETS.map((item) => item.id), PRESETS[0]!.id]);
    expect(engine.queue.map((item) => item.id)).toEqual(PRESETS.map((item) => item.id));
  });

  it("says when there is no room for another favourite, and keeps the ones saved", () => {
    const station = (index: number): Station => ({
      id: `station-${index}`,
      name: `Station ${index}`,
      url: `https://radio.example/${index}`,
    });
    const favorites = Array.from({ length: MAX_FAVORITES }, (_, index) => station(index));
    const { radio, engine, file } = setup({ settings: { enabled: true, favorites } });
    // A refusal at the limit writes nothing and leaves the native queue alone.
    const saved = file.read();
    const queue = engine.queue;
    expect(radio.favorite(station(MAX_FAVORITES))).toBe("full");
    expect(radio.getSnapshot().settings.favorites).toHaveLength(MAX_FAVORITES);
    expect(file.read()).toBe(saved);
    expect(engine.queue).toBe(queue);
    expect(radio.favorite(station(0))).toBe("removed");
    expect(radio.favorite(station(MAX_FAVORITES))).toBe("added");
    expect(engine.queue.map((item) => item.id)).toContain(`station-${MAX_FAVORITES}`);
  });

  it("says a favourite the saved settings refused did not stick", () => {
    const big = (index: number): Station => ({
      id: `station-${index}`,
      name: "N".repeat(120),
      url: `https://radio.example/${"s".repeat(900)}/${index}`,
      description: "D".repeat(200),
      homepage: `https://radio.example/${"h".repeat(900)}/${index}`,
    });
    const { radio, engine } = setup({ settings: { enabled: true } });
    let index = 0;
    let result = radio.favorite(big(index));
    while (result === "added") {
      index += 1;
      result = radio.favorite(big(index));
    }
    expect(result).toBe("full");
    expect(engine.queue.map((item) => item.id)).not.toContain(`station-${index}`);
    expect(index).toBeGreaterThan(0);
    expect(index).toBeLessThan(MAX_FAVORITES);
    expect(radio.getSnapshot().settings.favorites).toHaveLength(index);
  });

  it("keeps the engine's queue in step with favourites", () => {
    const { radio, engine } = setup({ settings: { enabled: true } });
    radio.favorite(KEXP);
    expect(engine.queue[0]!.id).toBe("kexp");
    radio.clearFavorites();
    expect(engine.queue[0]!.id).toBe(PRESETS[0]!.id);
  });

  it("picks up the process's player after a JavaScript reload", () => {
    const engine = new FakeEngine();
    engine.current = {
      status: "live",
      station: { id: KEXP.id, name: KEXP.name, url: KEXP.url },
      error: null,
      tapError: null,
    };
    const { radio } = setup({ settings: { enabled: true }, engine });
    expect(radio.getSnapshot()).toMatchObject({ status: "live", station: KEXP });
  });

  it("brings a player a reload left ducked back to the selected gain", () => {
    // The runtime that ducked it went away mid-dictation or mid-read; nothing ducks now.
    const engine = new FakeEngine();
    engine.current = {
      status: "live",
      station: { id: KEXP.id, name: KEXP.name, url: KEXP.url },
      error: null,
      tapError: null,
    };
    setup({ settings: { enabled: true, volume: 80 }, engine });
    expect(engine.gains.at(-1)).toBe(0.8);
    expect(engine.holds.at(-1)).toBe(false);
  });

  it("mutes and restores the previous volume", () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 70 } });
    radio.mute();
    expect(radio.getSnapshot().settings.volume).toBe(0);
    expect(engine.gains.at(-1)).toBe(0);
    radio.mute();
    expect(radio.getSnapshot().settings.volume).toBe(70);
    expect(engine.gains.at(-1)).toBe(0.7);
  });
});

describe("read aloud ducking", () => {
  it("ducks while read aloud fetches or speaks, and not once it pauses, stops or fails", () => {
    expect(
      (["idle", "loading", "playing", "paused", "error"] as const).map(readAloudDucks),
    ).toEqual([false, true, true, false, false]);
  });

  it("ducks and holds like dictation, and fades back once read aloud is done", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    const calls = [...engine.calls];

    setReadAloudReading(true);
    expect(engine.gains.at(-1)).toBeCloseTo(0.1);
    expect(engine.holds.at(-1)).toBe(true);
    expect(radio.getSnapshot()).toMatchObject({ ducked: true, status: "live" });

    setReadAloudReading(false);
    await settle();
    expect(engine.holds.at(-1)).toBe(false);
    vi.advanceTimersByTime(DUCK_RECOVERY_MS);
    expect(engine.gains.at(-1)).toBe(0.8);
    // Never paused or restarted: only the gain and the hold moved.
    expect(engine.calls).toEqual(calls);
  });

  it("follows a reader through its parts, a pause and a failure, and lets go when unsubscribed", async () => {
    let status: "idle" | "loading" | "playing" | "paused" | "error" = "idle";
    const listeners = new Set<() => void>();
    const reader = {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => ({ status }),
    };
    const seen: boolean[] = [];
    const release = duckRadioWhileReading(reader);
    for (const next of [
      "loading",
      "playing",
      "loading",
      "playing",
      "paused",
      "playing",
      "error",
    ] as const) {
      status = next;
      for (const listener of listeners) listener();
      await settle();
      seen.push(isRadioDucked());
    }
    expect(seen).toEqual([true, true, true, true, false, true, false]);
    status = "playing";
    for (const listener of listeners) listener();
    release();
    await settle();
    expect(isRadioDucked()).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it("stays ducked until both dictation and read aloud are done", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setDictationRecording(true);
    setReadAloudReading(true);
    setDictationRecording(false);
    await settle();
    vi.advanceTimersByTime(DUCK_RECOVERY_MS);
    expect(engine.gains.at(-1)).toBeCloseTo(0.1);
    expect(radio.getSnapshot().ducked).toBe(true);
    setReadAloudReading(false);
    await settle();
    vi.advanceTimersByTime(DUCK_RECOVERY_MS);
    expect(engine.gains.at(-1)).toBe(0.8);
    expect(radio.getSnapshot().ducked).toBe(false);
  });

  it("lets go of the hold when a hot reload replaces it mid-reading, and stops following the signal", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setReadAloudReading(true);
    expect(engine.holds.at(-1)).toBe(true);

    radio.dispose();
    expect(engine.holds.at(-1)).toBe(false);
    const holds = engine.holds.length;
    // Each reaches the listeners: a controller still subscribed would hold and release again.
    setReadAloudReading(false);
    await settle();
    setReadAloudReading(true);
    expect(engine.holds).toHaveLength(holds);
  });
});

describe("dictation ducking", () => {
  it("drops to min(volume, 50)/100 × 0.2 at once and fades back over 3 s without touching the stream", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    const calls = [...engine.calls];

    setDictationRecording(true);
    expect(engine.gains.at(-1)).toBeCloseTo(0.1);
    expect(radio.getSnapshot()).toMatchObject({ ducked: true, settings: { volume: 80 } });

    setDictationRecording(false);
    await settle();
    vi.advanceTimersByTime(DUCK_RECOVERY_MS / 2);
    expect(engine.gains.at(-1)!).toBeGreaterThan(0.4);
    expect(engine.gains.at(-1)!).toBeLessThan(0.5);
    vi.advanceTimersByTime(DUCK_RECOVERY_MS / 2);
    expect(engine.gains.at(-1)).toBe(0.8);
    vi.advanceTimersByTime(1_000);
    expect(engine.gains.at(-1)).toBe(0.8);

    expect(engine.calls).toEqual(calls);
    expect(radio.getSnapshot()).toMatchObject({ ducked: false, settings: { volume: 80 } });
  });

  it("caps a low volume's duck and applies volume changes made while ducked", () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 25 } });
    setDictationRecording(true);
    expect(engine.gains.at(-1)).toBeCloseTo(0.05);
    radio.setVolume(30);
    expect(engine.gains.at(-1)).toBeCloseTo(0.06);
    expect(radio.getSnapshot().settings.volume).toBe(30);
  });

  it("holds the stream through the recognizer's audio focus while recording, then lets go", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 60 } });
    radio.play(NIGHTRIDE);
    engine.live();
    const calls = [...engine.calls];
    setDictationRecording(true);
    expect(engine.holds).toEqual([false, true]);
    setDictationRecording(false);
    await settle();
    expect(engine.holds).toEqual([false, true, false]);
    // Ducked and restored, never paused or restarted for the microphone.
    expect(engine.calls).toEqual(calls);
    expect(radio.getSnapshot().status).toBe("live");
  });

  it("tells no listener of a release a listener before it already undid", async () => {
    const heard: boolean[] = [];
    const reDuck = subscribeRadioDuck((ducked) => {
      if (!ducked) setDictationRecording(true);
    });
    const record = subscribeRadioDuck((ducked) => heard.push(ducked));
    setReadAloudReading(true);
    setReadAloudReading(false);
    await settle();
    reDuck();
    record();
    expect(heard).not.toContain(false);
    expect(heard.at(-1)).toBe(true);
    expect(isRadioDucked()).toBe(true);
  });

  it("yields to another app's audio when it paused read aloud, instead of taking focus back", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setReadAloudReading(true);
    // The reading's player was paused by another app; read aloud then publishes paused.
    yieldRadioToOtherAudio();
    setReadAloudReading(false);
    await settle();
    expect(engine.holds).toEqual([false, true, false]);
    expect(engine.yields).toEqual([2]);
    expect(radio.getSnapshot().ducked).toBe(false);
    // It fades back up as usual: iOS has no focus to yield, and plays on.
    vi.advanceTimersByTime(DUCK_RECOVERY_MS);
    expect(engine.gains.at(-1)).toBe(0.8);
  });

  it("forgets a yield when the radio is ducked again in the same call stack", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setReadAloudReading(true);
    yieldRadioToOtherAudio();
    setReadAloudReading(true);
    await settle();
    setReadAloudReading(false);
    await settle();
    expect(engine.holds).toEqual([false, true, false]);
    expect(engine.yields).toEqual([]);
  });

  it("lets the radio back up without yielding when a reading ends or the user pauses it", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setReadAloudReading(true);
    setReadAloudReading(false);
    await settle();
    expect(engine.holds).toEqual([false, true, false]);
    expect(engine.yields).toEqual([]);
  });

  it("yields at once while dictation still holds the radio, and yields nothing when not reading", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    yieldRadioToOtherAudio();
    await settle();
    expect(engine.holds).toEqual([false]);
    setDictationRecording(true);
    setReadAloudReading(true);
    setReadAloudTakesFocus(true);
    yieldRadioToOtherAudio();
    await settle();
    setDictationRecording(false);
    await settle();
    // Held for dictation (watching), joined by a generated reading (not watching), then dictation's
    // alone again once the reading yields, which pauses the radio still held; let go without one.
    expect(engine.holds).toEqual([false, true, true, true, false]);
    expect(engine.watches).toEqual([false, true, false, true, false]);
    expect(engine.yields).toEqual([3]);
  });

  it("watches for other apps' focus unless read aloud's own player holds it", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    setDictationRecording(true);
    expect(engine.watches.at(-1)).toBe(true);
    setDictationRecording(false);
    await settle();
    // A reading loading is watched: nothing of Noli's holds focus yet.
    setReadAloudReading(true);
    expect(engine.watches.at(-1)).toBe(true);
    // Its own player is about to take focus: the radio stops watching first.
    setReadAloudTakesFocus(true);
    expect(engine.watches.at(-1)).toBe(false);
    setReadAloudReading(false);
    await settle();
    // The next reading loads watched again.
    setReadAloudReading(true);
    expect(engine.watches.at(-1)).toBe(true);
    // The system voice takes no focus: still watched.
    setReadAloudTakesFocus(false);
    expect(engine.watches.at(-1)).toBe(true);
    expect(engine.holds).toEqual([false, true, false, true, true, false, true]);
  });

  it("tells the other listeners when one throws, and skips one another removed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const heard: boolean[] = [];
    let removeLast = () => {};
    const throwing = subscribeRadioDuck(() => {
      throw new Error("listener failed");
    });
    const removing = subscribeRadioDuck(() => removeLast());
    const recording = subscribeRadioDuck((ducked) => heard.push(ducked));
    const removed: boolean[] = [];
    removeLast = subscribeRadioDuck((ducked) => removed.push(ducked));
    expect(() => setReadAloudReading(true)).not.toThrow();
    setReadAloudReading(false);
    await settle();
    for (const unsubscribe of [throwing, removing, recording, removeLast]) unsubscribe();
    expect(heard).toEqual([true, false]);
    expect(removed).toEqual([]);
    expect(warn).toHaveBeenCalledWith("A radio duck listener failed", expect.any(Error));
    warn.mockRestore();
  });

  it("never lets the radio up when one reason ends and another starts in the same call stack", async () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 80 } });
    radio.play(NIGHTRIDE);
    engine.live();
    // Read aloud restarting publishes idle then loading; dictation pauses read aloud and then ducks.
    setReadAloudReading(true);
    setReadAloudReading(false);
    setReadAloudReading(true);
    setReadAloudReading(false);
    setDictationRecording(true);
    await settle();
    // Never let go, and watched throughout: no player of Noli's took focus.
    expect(engine.holds).toEqual([false, true]);
    expect(engine.watches).toEqual([false, true]);
    expect(engine.gains.at(-1)).toBeCloseTo(0.1);
    expect(radio.getSnapshot().ducked).toBe(true);
  });

  it("releases a hold a surviving player kept from a runtime that reloaded mid-dictation", () => {
    const { radio, engine } = setup({ settings: { enabled: false } });
    radio.enable();
    expect(engine.holds).toEqual([false]);
  });

  it("holds an engine created while dictation records", () => {
    setDictationRecording(true);
    const { radio, engine } = setup({ settings: { enabled: false } });
    radio.enable();
    expect(engine.holds).toEqual([true]);
    expect(engine.watches).toEqual([true]);
  });

  it("plays a station chosen while ducked at the ducked gain", () => {
    const { radio, engine } = setup({ settings: { enabled: true, volume: 100 } });
    setDictationRecording(true);
    radio.play(KEXP);
    expect(engine.gains.at(-1)).toBeCloseTo(0.1);
  });
});

describe("now playing metadata", () => {
  const icecast = (title: string) =>
    json({
      icestats: { source: [{ listenurl: "https://stream.nightride.fm/nightride.mp3", title }] },
    });

  it("polls every 25 s while live, updates the lock screen, and stops when paused", async () => {
    let title = "Kavinsky - Nightcall";
    const network = fakeNetwork(async (url) =>
      url.includes("status-json") ? icecast(title) : json({ results: [] }),
    );
    const { radio, engine } = setup({ settings: { enabled: true }, network, appActive: false });
    radio.play(NIGHTRIDE);
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS);
    expect(network.requests).toHaveLength(0);

    engine.live();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.track).toEqual({ title: "Nightcall", artist: "Kavinsky" });
    expect(radio.getSnapshot().credit).toEqual({ artist: "Kavinsky", title: "Nightcall" });

    title = "Perturbator - Venger";
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS);
    expect(engine.track).toEqual({ title: "Venger", artist: "Perturbator" });
    // In the background only the lock-screen line is refreshed: no artist lookups.
    expect(network.requests.every((request) => request.url.includes("status-json"))).toBe(true);

    radio.toggle();
    const polls = network.requests.length;
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS * 2);
    expect(network.requests).toHaveLength(polls);
  });

  it("looks up the artist link in the foreground", async () => {
    const network = fakeNetwork(async (url) =>
      url.includes("status-json")
        ? icecast("Kavinsky - Nightcall")
        : json({
            results: [
              {
                wrapperType: "artist",
                artistName: "Kavinsky",
                artistLinkUrl: "https://music.apple.com/fr/artist/kavinsky/185853",
              },
            ],
          }),
    );
    const { radio, engine } = setup({ settings: { enabled: true }, network });
    radio.play(NIGHTRIDE);
    engine.live();
    await vi.advanceTimersByTimeAsync(0);
    expect(radio.getSnapshot().artistUrl).toBe("https://music.apple.com/fr/artist/kavinsky/185853");
  });

  it("never polls stations without a status endpoint, and failures leave playback alone", async () => {
    const network = fakeNetwork(async () => {
      throw new Error("offline");
    });
    const { radio, engine } = setup({ settings: { enabled: true }, network });
    radio.play(KEXP);
    engine.live();
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS * 2);
    expect(network.requests).toHaveLength(0);
    radio.play(NIGHTRIDE);
    engine.live();
    await vi.advanceTimersByTimeAsync(NOW_PLAYING_POLL_MS);
    expect(network.requests.length).toBeGreaterThan(0);
    expect(radio.getSnapshot().status).toBe("live");
  });
});
