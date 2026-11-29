import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import {
  AccessibilityInfo,
  AppState,
  type AppStateStatus,
  type EmitterSubscription,
} from "react-native";

import { FakeEngine } from "./__fixtures__/engine";
import { fakeNetwork, json, memoryFile } from "./__fixtures__/network";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import { RadioContext, useTrace } from "./hooks";
import { DEFAULT_SETTINGS, serializeSettings, SettingsStore } from "./settings";
import { PRESETS } from "./stations";
import { TRACE_FRAME_MS } from "./waveform";

let appState: AppStateStatus = "active";
const appStateListeners = new Set<(state: AppStateStatus) => void>();

beforeEach(() => {
  jest.useFakeTimers();
  appState = "active";
  Object.defineProperty(AppState, "currentState", { configurable: true, get: () => appState });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.add(listener as (state: AppStateStatus) => void);
    return { remove: () => appStateListeners.delete(listener as (state: AppStateStatus) => void) };
  });
});
afterEach(() => {
  appStateListeners.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function setAppState(next: AppStateStatus) {
  appState = next;
  await act(async () => {
    for (const listener of [...appStateListeners]) listener(next);
  });
}

function liveRadio(engine: FakeEngine): RadioController {
  const radio = new RadioController({
    settings: new SettingsStore(
      memoryFile(serializeSettings({ ...DEFAULT_SETTINGS, enabled: true })),
    ),
    artists: new ArtistCache(memoryFile()),
    network: fakeNetwork(async () => json({})),
    engine: () => engine,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    appActive: () => appState === "active",
    development: false,
  });
  radio.play(PRESETS[0]!);
  engine.live();
  return radio;
}

function provider(radio: RadioController) {
  function RadioProvider({ children }: { children: ReactNode }) {
    return <RadioContext.Provider value={radio}>{children}</RadioContext.Provider>;
  }
  return RadioProvider;
}

describe("the trace's sampling lease", () => {
  it("is released while the app is inactive or in the background, without touching playback", async () => {
    const engine = new FakeEngine();
    const radio = liveRadio(engine);
    await renderHook(() => useTrace("mini", true), { wrapper: provider(radio) });
    expect(engine.sampling).toBe(true);

    for (const state of ["inactive", "background"] as const) {
      await setAppState(state);
      expect(engine.sampling).toBe(false);
      await act(async () => {
        jest.advanceTimersByTime(TRACE_FRAME_MS * 3);
      });
      await setAppState("active");
      expect(engine.sampling).toBe(true);
    }
    expect(engine.calls).toEqual([`play:${PRESETS[0]!.id}`]);
    expect(radio.getSnapshot().status).toBe("live");
  });

  it("is released under reduced motion, without touching playback", async () => {
    let reduceMotion: ((value: boolean) => void) | undefined;
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation((event, handler) => {
      if (event === "reduceMotionChanged") reduceMotion = handler as (value: boolean) => void;
      // Only remove() is called on the subscription.
      return { remove: jest.fn() } as unknown as EmitterSubscription;
    });
    const engine = new FakeEngine();
    const radio = liveRadio(engine);
    await renderHook(() => useTrace("full", true), { wrapper: provider(radio) });
    expect(engine.sampling).toBe(true);

    await act(async () => reduceMotion?.(true));
    expect(engine.sampling).toBe(false);
    await act(async () => reduceMotion?.(false));
    expect(engine.sampling).toBe(true);
    expect(radio.getSnapshot().status).toBe("live");
  });

  it("is released when the trace leaves the screen", async () => {
    const engine = new FakeEngine();
    const radio = liveRadio(engine);
    const { rerender } = await renderHook(
      ({ visible }: { visible: boolean }) => useTrace("full", visible),
      {
        wrapper: provider(radio),
        initialProps: { visible: true },
      },
    );
    expect(engine.sampling).toBe(true);
    await rerender({ visible: false });
    expect(engine.sampling).toBe(false);
  });
});
