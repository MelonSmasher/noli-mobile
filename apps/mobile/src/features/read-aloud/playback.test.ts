import { startSpeechSynthesis } from "@noli/client-runtime/voice-input";
import { DEFAULT_READ_ALOUD_SETTINGS, EnvironmentId } from "@noli/contracts";
import { expect, it, vi } from "vite-plus/test";
import * as Speech from "expo-speech";
import { AppState, Platform } from "react-native";
import { createAudioPlayer, setAudioModeAsync, type AudioStatus } from "expo-audio";
import { acquireAudioSession, releaseAudioSession } from "../../lib/audioSession";
import { isRadioDucked, setDictationRecording, subscribeRadioDuck } from "../radio/duck-signal";
import { readAloudController } from "./playback";

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return "active";
    },
    addEventListener: () => ({ remove() {} }),
  },
  Platform: {
    get OS() {
      return "ios";
    },
  },
}));
vi.mock("expo-speech", () => ({
  getAvailableVoicesAsync: vi.fn(async () => []),
  speak: vi.fn(),
  resume: vi.fn(async () => {}),
  pause: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}));
vi.mock("expo-audio", () => ({
  AudioModule: { setAudioSessionOwner: vi.fn() },
  setAudioModeAsync: vi.fn(async () => {}),
  setIsAudioActiveAsync: vi.fn(async () => {}),
  createAudioPlayer: vi.fn(),
}));
vi.mock("../../state/atom-registry", async () => {
  const Option = await import("effect/Option");
  return { appAtomRegistry: { get: () => Option.some({ environmentId: "host" }) } };
});
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("../../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => null },
}));
vi.mock("@noli/client-runtime/voice-input", () => ({
  startSpeechSynthesis: vi.fn(() => ({ kind: "audio" })),
  getSpeechSynthesisTimings: vi.fn(() => ({ kind: "timings" })),
  getSpeechSynthesisModels: vi.fn((_prepared: unknown, provider: string) => ({
    kind: "catalog",
    provider,
  })),
}));
vi.mock("../voice-input/voiceDestination", async () => {
  const { EMPTY_SPEECH_SYNTHESIS_CATALOG } = await import("@noli/contracts");
  return {
    runSpeech: async (operation: { kind: string; provider?: string }) =>
      operation.kind === "catalog"
        ? {
            ...EMPTY_SPEECH_SYNTHESIS_CATALOG,
            defaultModel: "server-model",
            speedAppliedByProvider: operation.provider !== "openrouter",
          }
        : operation.kind === "timings"
          ? { words: [], done: true }
          : { url: "https://host.test/api/voice/synthesis/audio?token=stream", token: "stream" },
  };
});

it("falls back from a removed system voice and completes playback", async () => {
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  vi.mocked(Speech.speak).mockImplementation((_text, options) => options?.onDone?.());
  try {
    await readAloudController.start("system", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
      voice: "removed-voice",
    });
    expect(Speech.speak).toHaveBeenLastCalledWith(
      "reply.",
      expect.not.objectContaining({ voice: "removed-voice" }),
    );
    expect(readAloudController.getSnapshot().status).toBe("idle");
  } finally {
    readAloudController.stop();
  }
});

it.each(["ios", "android"] as const)("syncs system controls on %s", async (os) => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue(os);
  const started = Promise.withResolvers<void>();
  const playing = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") playing.resolve();
  });
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    readAloudController.stop();
    unsubscribe();
  });
  const player = {
    play: vi.fn(() => started.resolve()),
    pause: vi.fn(),
    release: vi.fn(),
    setPlaybackRate: vi.fn(),
    setActiveForLockScreen: vi.fn(),
    addListener:
      vi.fn<(_event: string, listener: (status: Partial<AudioStatus>) => void) => void>(),
  };
  vi.mocked(createAudioPlayer).mockReturnValue(
    player as unknown as ReturnType<typeof createAudioPlayer>,
  );
  const run = readAloudController.start("cloud", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "openrouter",
    speed: 1.25,
    environmentId: EnvironmentId.make("host"),
    backgroundPlayback: true,
  });
  await started.promise;
  await playing.promise;
  expect(player.setPlaybackRate).toHaveBeenCalledWith(1.25);
  // Audio the provider did not speed up follows a new speed through the player rate alone.
  await readAloudController.setSpeed(1.5);
  expect(player.setPlaybackRate).toHaveBeenLastCalledWith(1.5);
  expect(createAudioPlayer).toHaveBeenLastCalledWith(
    "https://host.test/api/voice/synthesis/audio?token=stream",
    expect.anything(),
  );
  expect(startSpeechSynthesis).toHaveBeenLastCalledWith(
    expect.anything(),
    "openrouter",
    expect.objectContaining({ model: "server-model", speed: 1.25 }),
  );
  const statusChanged = player.addListener.mock.calls[0]![1];
  const pausedStatus = {
    currentTime: 1,
    duration: os === "android" ? 0 : 10,
    playbackState: "ready",
    playing: false,
    isLoaded: true,
    isBuffering: false,
    timeControlStatus: "paused",
  };
  statusChanged({
    ...pausedStatus,
    playbackState: "buffering",
    isBuffering: true,
    timeControlStatus: "waiting",
  });
  expect(readAloudController.getSnapshot().status).toBe("playing");
  statusChanged({
    ...pausedStatus,
    currentTime: pausedStatus.duration,
    playbackState: "ended",
  });
  expect(readAloudController.getSnapshot().status).toBe("playing");
  statusChanged(pausedStatus);
  expect(readAloudController.getSnapshot().status).toBe("paused");
  expect(player.setActiveForLockScreen).toHaveBeenLastCalledWith(true, expect.anything());
  const pausedRecorder = acquireAudioSession("recording");
  try {
    expect(player.setActiveForLockScreen).toHaveBeenLastCalledWith(false);
  } finally {
    await releaseAudioSession(pausedRecorder);
  }
  await readAloudController.resume();
  statusChanged(pausedStatus);
  const resumed = Promise.withResolvers<void>();
  const unsubscribeResume = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") resumed.resolve();
  });
  cleanup.defer(unsubscribeResume);
  statusChanged({ playing: true, isLoaded: true });
  await resumed.promise;
  const recorder = acquireAudioSession("recording");
  try {
    expect(player.setActiveForLockScreen).toHaveBeenLastCalledWith(false);
  } finally {
    readAloudController.stop();
    await run;
    await releaseAudioSession(recorder);
    unsubscribe();
  }
});

it("keeps a reply resumable when recording takes focus while playback activates", async () => {
  const activating = Promise.withResolvers<void>();
  const activated = Promise.withResolvers<void>();
  vi.mocked(setAudioModeAsync).mockImplementationOnce(async () => {
    activating.resolve();
    await activated.promise;
  });
  const player = {
    play: vi.fn(),
    pause: vi.fn(),
    release: vi.fn(),
    setPlaybackRate: vi.fn(),
    setActiveForLockScreen: vi.fn(),
    addListener: vi.fn(),
  };
  vi.mocked(createAudioPlayer).mockReturnValue(
    player as unknown as ReturnType<typeof createAudioPlayer>,
  );
  const settled = Promise.withResolvers<string>();
  const unsubscribe = readAloudController.subscribe(() => {
    const { status } = readAloudController.getSnapshot();
    if (status === "playing" || status === "error") settled.resolve(status);
  });
  void readAloudController.start("cloud", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "xai",
    speed: 1.25,
    environmentId: EnvironmentId.make("host"),
  });
  await activating.promise;
  const recorder = acquireAudioSession("recording");
  try {
    expect(readAloudController.getSnapshot().status).toBe("paused");
    activated.resolve();
    await readAloudController.resume();
    expect(await settled.promise).toBe("playing");
    // The provider made this audio at 1.25×, so 1.5× plays it 1.2 times as fast.
    expect(player.setPlaybackRate).not.toHaveBeenCalled();
    await readAloudController.setSpeed(1.5);
    expect(player.setPlaybackRate).toHaveBeenLastCalledWith(1.2);
  } finally {
    unsubscribe();
    readAloudController.stop();
    await releaseAudioSession(recorder);
  }
});

it("cancels Android default speech while the native engine initializes", async () => {
  using _os = vi.spyOn(Platform, "OS", "get").mockReturnValue("android");
  const loading = Promise.withResolvers<void>();
  const initialized = Promise.withResolvers<Speech.Voice[]>();
  vi.mocked(Speech.getAvailableVoicesAsync).mockClear();
  vi.mocked(Speech.getAvailableVoicesAsync).mockImplementationOnce(() => {
    loading.resolve();
    return initialized.promise;
  });
  vi.mocked(Speech.speak).mockClear();
  const run = readAloudController.start("android", "reply", {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "system",
    voice: "",
  });
  expect(Speech.getAvailableVoicesAsync).toHaveBeenCalled();
  await loading.promise;
  readAloudController.stop();
  initialized.resolve([]);
  await run;
  expect(Speech.speak).not.toHaveBeenCalled();
});

it.each(["system", "xai"] as const)(
  "keeps %s silent when backgrounded during activation",
  async (provider) => {
    using state = vi.spyOn(AppState, "currentState", "get").mockReturnValue("active");
    const activating = Promise.withResolvers<void>();
    const activated = Promise.withResolvers<void>();
    vi.mocked(setAudioModeAsync).mockImplementationOnce(async () => {
      activating.resolve();
      await activated.promise;
    });
    const play = vi.fn();
    vi.mocked(Speech.speak).mockClear();
    const player = {
      play,
      pause: vi.fn(),
      release: vi.fn(),
      addListener: vi.fn(),
      setActiveForLockScreen: vi.fn(),
    };
    vi.mocked(createAudioPlayer).mockReturnValue(
      player as unknown as ReturnType<typeof createAudioPlayer>,
    );
    const paused = Promise.withResolvers<void>();
    const unsubscribe = readAloudController.subscribe(() => {
      if (["paused", "playing"].includes(readAloudController.getSnapshot().status))
        paused.resolve();
    });
    const run = readAloudController.start("activation", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider,
      environmentId: EnvironmentId.make("host"),
      backgroundPlayback: false,
    });
    try {
      await activating.promise;
      state.mockReturnValue("background");
      activated.resolve();
      await paused.promise;
      expect(play).not.toHaveBeenCalled();
      expect(Speech.speak).not.toHaveBeenCalled();
    } finally {
      readAloudController.stop();
      await run;
      unsubscribe();
    }
  },
);

it("ducks the radio while it reads, and lets it back up once the reading is done", async () => {
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  let finish: () => void = () => {};
  vi.mocked(Speech.speak).mockImplementation((_text, options) => {
    finish = () => options?.onDone?.();
  });
  const speaking = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") speaking.resolve();
  });
  try {
    const reading = readAloudController.start("system", "reply", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
    });
    await speaking.promise;
    expect(isRadioDucked()).toBe(true);
    finish();
    await reading;
    expect(readAloudController.getSnapshot().status).toBe("idle");
    expect(isRadioDucked()).toBe(false);
  } finally {
    unsubscribe();
    readAloudController.stop();
  }
});

it("pauses a reading something else stopped, yields the radio to it, and resumes where it was", async () => {
  vi.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([]);
  const stops: Array<() => void> = [];
  const boundaries: Array<(charIndex: number) => void> = [];
  vi.mocked(Speech.speak).mockImplementation((_text, options) => {
    stops.push(() => options?.onStopped?.());
    // Native boundary events carry only the offset; expo-speech also types the web callback.
    const onBoundary = options?.onBoundary as ((event: { charIndex: number }) => void) | undefined;
    boundaries.push((charIndex) => onBoundary?.({ charIndex }));
  });
  const speaking = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") speaking.resolve();
  });
  const releases: boolean[] = [];
  const watched: boolean[] = [];
  const unsubscribeDuck = subscribeRadioDuck((ducked, yieldFocus, watchFocus) => {
    if (!ducked) releases.push(yieldFocus);
    else watched.push(watchFocus);
  });
  try {
    void readAloudController.start("system", "One two three.", {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "system",
    });
    await speaking.promise;
    // The system voice takes no focus: once it reads, the held radio watches for other apps.
    expect(watched.at(-1)).toBe(true);
    const spoken = vi.mocked(Speech.speak).mock.calls.length;
    const text = vi.mocked(Speech.speak).mock.calls.at(-1)![0];
    boundaries.at(-1)!(4);
    stops.at(-1)!();
    expect(readAloudController.getSnapshot().status).toBe("paused");
    // The radio comes back a microtask later, unless something ducks it again first.
    await Promise.resolve();
    expect(isRadioDucked()).toBe(false);
    // Stopped by the system, not by the user: the radio does not take focus back from it.
    expect(releases).toEqual([true]);
    await readAloudController.resume();
    // Spoken again from the word it reached, not resumed: the system dropped the utterance.
    expect(vi.mocked(Speech.speak).mock.calls.length).toBe(spoken + 1);
    expect(vi.mocked(Speech.speak).mock.calls.at(-1)![0]).toBe(text.slice(4));
    expect(text.slice(4)).not.toBe(text);
    expect(isRadioDucked()).toBe(true);
  } finally {
    unsubscribe();
    unsubscribeDuck();
    readAloudController.stop();
  }
});

/** Starts a generated reading on a fake player, resolving once it plays, with its status listener. */
async function generatedReading(
  overrides: { readonly backgroundPlayback?: boolean } = {},
  text = "reply",
) {
  let emit: (status: Partial<AudioStatus>) => void = () => {};
  const player = {
    play: vi.fn(),
    pause: vi.fn(),
    release: vi.fn(),
    remove: vi.fn(),
    replace: vi.fn(),
    setPlaybackRate: vi.fn(),
    setActiveForLockScreen: vi.fn(),
    currentTime: 1,
    playbackRate: 1,
    playing: true,
    addListener: vi.fn((_event: string, listener: (status: Partial<AudioStatus>) => void) => {
      emit = listener;
      return { remove: () => {} };
    }),
  };
  vi.mocked(createAudioPlayer).mockReturnValue(
    player as unknown as ReturnType<typeof createAudioPlayer>,
  );
  const playing = Promise.withResolvers<void>();
  const unsubscribe = readAloudController.subscribe(() => {
    if (readAloudController.getSnapshot().status === "playing") playing.resolve();
  });
  void readAloudController.start("cloud", text, {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "xai",
    environmentId: EnvironmentId.make("host"),
    ...overrides,
  });
  await playing.promise;
  unsubscribe();
  return { emit: (status: Partial<AudioStatus>) => emit(status) };
}

it.each(["ios", "android"] as const)(
  "yields the radio when another app's audio pauses a generated reading on %s",
  async (os) => {
    const platform = vi.spyOn(Platform, "OS", "get").mockReturnValue(os);
    const releases: boolean[] = [];
    const unsubscribeDuck = subscribeRadioDuck((ducked, yieldFocus) => {
      if (!ducked) releases.push(yieldFocus);
    });
    try {
      const reading = await generatedReading();
      // The player stopped on its own, ready and not buffering, while the reading still plays.
      // Android's streamed speech has no known duration.
      reading.emit({
        isLoaded: true,
        playing: false,
        isBuffering: false,
        timeControlStatus: "paused",
        playbackState: "ready",
        duration: os === "android" ? 0 : 10,
        currentTime: os === "android" ? 0 : 1,
        didJustFinish: false,
      });
      expect(readAloudController.getSnapshot().status).toBe("paused");
      await Promise.resolve();
      expect(releases).toEqual([true]);
    } finally {
      platform.mockRestore();
      unsubscribeDuck();
      readAloudController.stop();
    }
  },
);

it("does not yield the radio when dictation takes the session from a reading", async () => {
  const releases: boolean[] = [];
  const unsubscribeDuck = subscribeRadioDuck((ducked, yieldFocus) => {
    if (!ducked) releases.push(yieldFocus);
  });
  let recorder: ReturnType<typeof acquireAudioSession> | null = null;
  try {
    await generatedReading();
    // What VoiceInputProvider does: take the recording session, then duck for dictation, in one stack.
    recorder = acquireAudioSession("recording");
    setDictationRecording(true);
    expect(readAloudController.getSnapshot().status).toBe("paused");
    await Promise.resolve();
    expect(releases).toEqual([]);
    expect(isRadioDucked()).toBe(true);
  } finally {
    setDictationRecording(false);
    unsubscribeDuck();
    readAloudController.stop();
    if (recorder) await releaseAudioSession(recorder);
  }
});

it("does not yield the radio when expo-audio pauses a reading for leaving the app", async () => {
  const state = vi.spyOn(AppState, "currentState", "get").mockReturnValue("active");
  const releases: boolean[] = [];
  const unsubscribeDuck = subscribeRadioDuck((ducked, yieldFocus) => {
    if (!ducked) releases.push(yieldFocus);
  });
  try {
    const reading = await generatedReading({ backgroundPlayback: false });
    // Without background playback, expo-audio pauses the player as the app leaves the foreground.
    state.mockReturnValue("background");
    reading.emit({
      isLoaded: true,
      playing: false,
      isBuffering: false,
      timeControlStatus: "paused",
      playbackState: "ready",
      duration: 10,
      currentTime: 1,
      didJustFinish: false,
    });
    await Promise.resolve();
    expect(releases).toEqual([false]);
  } finally {
    state.mockRestore();
    unsubscribeDuck();
    readAloudController.stop();
  }
});

it("lets the held radio watch between a generated reading's parts", async () => {
  const watched: boolean[] = [];
  const second = Promise.withResolvers<void>();
  const unsubscribeDuck = subscribeRadioDuck((ducked, _yieldFocus, watchFocus) => {
    if (!ducked) return;
    watched.push(watchFocus);
    if (watched.length >= 4) second.resolve();
  });
  try {
    // Longer than one part of generated speech (32,000 characters).
    const reading = await generatedReading({}, "Word. ".repeat(6000));
    reading.emit({ isLoaded: true, didJustFinish: true, playing: false });
    await second.promise;
    // Loading watched, the first part's player playing, watched between parts, the second playing.
    expect(watched.slice(0, 4)).toEqual([true, false, true, false]);
  } finally {
    unsubscribeDuck();
    readAloudController.stop();
  }
});
