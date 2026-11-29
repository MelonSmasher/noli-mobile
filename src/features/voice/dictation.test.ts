import { FakeEngine } from "../radio/__fixtures__/engine";
import { fakeNetwork, json, memoryFile } from "../radio/__fixtures__/network";
import { ArtistCache } from "../radio/artists";
import { RadioController } from "../radio/controller";
import { isDictationRecording, setDictationRecording } from "../radio/recording-signal";
import { DEFAULT_SETTINGS, serializeSettings, SettingsStore } from "../radio/settings";
import { PRESETS } from "../radio/stations";
import { FakeNative, testDictation as setup } from "./__fixtures__/native";
import { MAX_RECORDING_MS, type DictationTarget } from "./dictation";
import type { VoiceSettings } from "./settings";

/** A draft's prose with the composer's side effects recorded. */
class FakeTarget implements DictationTarget {
  readonly notices: { message: string; tone: string }[] = [];
  readonly sent: string[] = [];
  constructor(public prose = "") {}
  read = () => this.prose;
  write = (prose: string) => void (this.prose = prose);
  send = (prose: string) => void this.sent.push(prose);
  notify = (message: string, tone: "bad" | "info") => void this.notices.push({ message, tone });
}

beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
afterEach(() => {
  setDictationRecording(false);
  jest.useRealTimers();
});

describe("recording on the device", () => {
  it("asks for an on-device session and writes partials at the caret, then the final text", async () => {
    const { native, controller, owner } = setup();
    const target = new FakeTarget("Fix it.And ship");
    expect(await controller.start(owner, target, 7)).toEqual({ kind: "started" });
    expect(native.starts).toEqual([
      { language: "en-US", onDevice: true, maxMs: MAX_RECORDING_MS, keepSessionActive: false },
    ]);
    native.transcript("then");
    native.transcript("then test");
    expect(target.prose).toBe("Fix it. then test And ship");
    controller.stop(owner);
    native.transcript("Then test it.", true);
    native.end("stopped");
    expect(target.prose).toBe("Fix it. Then test it. And ship");
    expect(controller.getSnapshot().phase).toBe("idle");
  });

  it("never alters the user's text: any edit lets go of the transcript", async () => {
    const { native, controller, owner } = setup();
    const target = new FakeTarget("start ");
    await controller.start(owner, target, 6);
    native.transcript("one");
    target.prose = `${target.prose} after`;
    native.transcript("one two", true);
    native.end("stopped");
    expect(target.prose).toBe("start one after");
  });

  it("lets go of a transcript the user edited and writes nothing more", async () => {
    const { native, controller, owner } = setup();
    const target = new FakeTarget("start ");
    await controller.start(owner, target, 6);
    native.transcript("one two");
    target.prose = target.prose.replace("one two", "mine");
    native.transcript("one two three", true);
    native.end("stopped");
    expect(target.prose).toBe("start mine");
  });

  it("ducks the radio while the microphone is open and restores it when stopped", async () => {
    const engine = new FakeEngine();
    const radio = new RadioController({
      settings: new SettingsStore(
        memoryFile(serializeSettings({ ...DEFAULT_SETTINGS, enabled: true, volume: 40 })),
      ),
      artists: new ArtistCache(memoryFile()),
      network: fakeNetwork(async () => json({})),
      engine: () => engine,
      clock: {
        now: () => Date.now(),
        setTimeout: (run, ms) => setTimeout(run, ms),
        clearTimeout: (handle) => clearTimeout(handle as number),
      },
      appActive: () => true,
      development: false,
    });
    radio.play(PRESETS[1]!);
    engine.live();
    const { native, controller, owner } = setup({
      radio: {
        holdsAudio: () => radio.getSnapshot().status === "live",
        subscribe: radio.subscribe,
      },
    });
    expect(engine.gains.at(-1)).toBeCloseTo(0.4);
    await controller.start(owner, new FakeTarget(), 0);
    // Desktop's level: 20 % of the chosen volume, capped at 50 %.
    expect(engine.gains.at(-1)).toBeCloseTo(0.08);
    expect(native.starts[0]!.keepSessionActive).toBe(true);
    expect(radio.getSnapshot()).toMatchObject({ status: "live", ducked: true });
    controller.stop(owner);
    expect(radio.getSnapshot().ducked).toBe(false);
    jest.advanceTimersByTime(3_000);
    expect(engine.gains.at(-1)).toBeCloseTo(0.4);
    expect(radio.getSnapshot().status).toBe("live");
  });

  it("tells the native side when the radio starts or stops during a recording", async () => {
    let playing = false;
    const listeners: (() => void)[] = [];
    const { native, controller, owner } = setup({
      radio: {
        holdsAudio: () => playing,
        subscribe: (listener) => {
          listeners.push(listener);
          return () => listeners.splice(listeners.indexOf(listener), 1);
        },
      },
    });
    await controller.start(owner, new FakeTarget(), 0);
    playing = true;
    for (const listener of listeners) listener();
    expect(native.keeps).toEqual([true]);
    controller.cancel(owner);
    expect(listeners).toHaveLength(0);
  });

  it("plays a haptic on start and stop", async () => {
    const { native, controller, owner, haptics } = setup();
    await controller.start(owner, new FakeTarget(), 0);
    controller.stop(owner);
    native.end("stopped");
    expect(haptics).toEqual(["dictationStart", "dictationStop"]);
  });
});

describe("network recognition needs an explicit opt-in", () => {
  it("asks before any recording and makes no recognition request", async () => {
    const { native, controller, owner } = setup({ settings: { language: "fr-FR" } });
    const target = new FakeTarget();
    expect(await controller.start(owner, target, 0)).toEqual({
      kind: "consent",
      language: "fr-FR",
    });
    expect(native.starts).toEqual([]);
    expect(native.requested).toBe(0);
    expect(isDictationRecording()).toBe(false);
  });

  it("declining leaves voice off for the language", async () => {
    const { native, controller, owner, settings } = setup({ settings: { language: "fr-FR" } });
    settings.setNetworkConsent("fr-FR", "declined");
    expect(controller.engine()).toBeNull();
    await controller.loadSupport();
    expect(controller.engine()).toEqual({ kind: "declined", language: "fr-FR" });
    expect((await controller.start(owner, new FakeTarget(), 0)).kind).toBe("unavailable");
    expect(native.starts).toEqual([]);
  });

  it("after accepting, records over the network for that language only", async () => {
    const { native, controller, owner, settings } = setup({ settings: { language: "fr-FR" } });
    settings.setNetworkConsent("fr-FR", "accepted");
    await controller.start(owner, new FakeTarget(), 0);
    expect(native.starts.at(-1)).toMatchObject({ language: "fr-FR", onDevice: false });
    expect(controller.getSnapshot().engine).toBe("network");
  });

  it("never falls back to the network when an on-device session fails", async () => {
    const native = new FakeNative();
    native.startError = { code: "on_device_unavailable", message: "gone" };
    const { controller, owner, settings } = setup({ native });
    settings.setNetworkConsent("en-US", "accepted");
    const outcome = await controller.start(owner, new FakeTarget(), 0);
    expect(outcome.kind).toBe("failed");
    expect(native.starts).toHaveLength(1);
    expect(native.starts[0]!.onDevice).toBe(true);
    expect(isDictationRecording()).toBe(false);
  });

  it("does not offer the network instead of a missing language pack", async () => {
    const { native, controller, owner } = setup({ settings: { language: "de-DE" } });
    await controller.loadSupport();
    expect(controller.engine()).toEqual({ kind: "install", language: "de-DE" });
    expect((await controller.start(owner, new FakeTarget(), 0)).kind).toBe("unavailable");
    expect(native.starts).toEqual([]);
  });
});

describe("permissions", () => {
  it("a refused microphone records nothing, ducks nothing and says where to allow it", async () => {
    const native = new FakeNative();
    native.permissionsResult = { microphone: "denied", speech: "granted", canAskAgain: false };
    const { controller, owner } = setup({ native });
    expect(await controller.start(owner, new FakeTarget(), 0)).toEqual({
      kind: "denied",
      canAskAgain: false,
    });
    expect(native.requested).toBe(0);
    expect(native.starts).toEqual([]);
    expect(isDictationRecording()).toBe(false);
    expect(controller.getSnapshot().phase).toBe("idle");
  });

  it("asks on first use and stops at a denial", async () => {
    const native = new FakeNative();
    native.permissionsResult = {
      microphone: "undetermined",
      speech: "undetermined",
      canAskAgain: true,
    };
    native.requestResult = { microphone: "granted", speech: "denied", canAskAgain: false };
    const { controller, owner } = setup({ native });
    expect((await controller.start(owner, new FakeTarget(), 0)).kind).toBe("denied");
    expect(native.requested).toBe(1);
    expect(native.starts).toEqual([]);
  });

  it("a push-to-talk button released during the prompt starts nothing", async () => {
    const native = new FakeNative();
    native.permissionsResult = { microphone: "undetermined", speech: "granted", canAskAgain: true };
    const { controller, owner } = setup({ native });
    expect(await controller.start(owner, new FakeTarget(), 0, () => false)).toEqual({
      kind: "cancelled",
    });
    expect(native.starts).toEqual([]);
  });
});

describe("ending a recording", () => {
  it("stops at 120 s, keeps the text and does not auto-send", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("a long prompt");
    jest.advanceTimersByTime(MAX_RECORDING_MS - 1);
    expect(native.stops).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(native.stops).toEqual([1]);
    expect(isDictationRecording()).toBe(false);
    native.transcript("A long prompt.", true);
    native.end("stopped");
    expect(target.prose).toBe("A long prompt.");
    expect(target.sent).toEqual([]);
    expect(target.notices[0]!.message).toMatch(/2-minute limit/);
  });

  it("the native limit ends it the same way", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("words", true);
    native.end("limit");
    expect(target.prose).toBe("words");
    expect(target.sent).toEqual([]);
    expect(target.notices[0]!.message).toMatch(/2-minute limit/);
    expect(controller.getSnapshot().phase).toBe("idle");
  });

  it("a cancel the native side made on its own ends the recording, keeps the text, releases the radio", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("kept words");
    expect(isDictationRecording()).toBe(true);
    // The voice module was torn down (JavaScript and the radio live on).
    native.end("cancelled");
    expect(isDictationRecording()).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ phase: "idle", owner: null });
    expect(target.prose).toBe("kept words");
    expect(target.sent).toEqual([]);
    // A new recording can start.
    expect((await controller.start(owner, target, 10)).kind).toBe("started");
  });

  it("cancel removes the transcript, ignores late results and lowers the duck", async () => {
    const { native, controller, owner } = setup();
    const target = new FakeTarget("keep this");
    await controller.start(owner, target, 9);
    native.transcript("drop this");
    expect(target.prose).toBe("keep this drop this");
    controller.cancel(owner);
    expect(target.prose).toBe("keep this");
    expect(native.cancels).toEqual([1]);
    expect(isDictationRecording()).toBe(false);
    native.transcript("drop this late", true);
    native.end("cancelled");
    expect(target.prose).toBe("keep this");
    expect(target.notices).toEqual([]);
  });

  it("cancel while the microphone opens cancels the session it opens", async () => {
    const native = new FakeNative();
    const { promise, resolve: open } = Promise.withResolvers<void>();
    native.hold = promise;
    const { controller, owner } = setup({ native });
    const started = controller.start(owner, new FakeTarget(), 0);
    await jest.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().phase).toBe("starting");
    controller.cancel(owner);
    open();
    expect(await started).toEqual({ kind: "cancelled" });
    expect(native.cancels).toEqual([1]);
    expect(isDictationRecording()).toBe(false);
  });

  it("an interruption keeps the text, says so and never auto-sends", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("half a thought");
    native.transcript("half a thought", true);
    native.end("interrupted");
    expect(target.prose).toBe("half a thought");
    expect(target.sent).toEqual([]);
    expect(target.notices).toEqual([
      { message: "Dictation stopped: a call or another app took the microphone.", tone: "info" },
    ]);
    expect(isDictationRecording()).toBe(false);
  });

  it("leaving the foreground stops without sending", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    controller.background();
    expect(native.stops).toEqual([1]);
    native.transcript("text", true);
    native.end("stopped");
    expect(target.sent).toEqual([]);
    expect(target.notices[0]!.message).toMatch(/left the screen/);
  });

  it("Stop, then leaving the foreground before the final result, never auto-sends", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("ship it");
    controller.stop(owner);
    controller.background();
    // A native side that still reports the user's stop.
    native.transcript("Ship it.", true);
    native.end("stopped");
    expect(target.prose).toBe("Ship it.");
    expect(target.sent).toEqual([]);
  });

  it("a stop whose final result never came keeps the partial and never auto-sends", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("half");
    controller.stop(owner);
    // Native timeout or error after Stop: the end, no transcript marked final.
    native.end("stopped");
    expect(target.prose).toBe("half");
    expect(target.sent).toEqual([]);
  });

  it("an end that arrives before start resolves is not lost", async () => {
    const native = new FakeNative();
    const { promise, resolve: open } = Promise.withResolvers<void>();
    native.hold = promise;
    const { controller, owner } = setup({ native });
    const target = new FakeTarget();
    const started = controller.start(owner, target, 0);
    await jest.advanceTimersByTimeAsync(0);
    native.transcript("quick", true, 1);
    native.end("error", 1, "audio");
    open();
    await started;
    expect(target.prose).toBe("quick");
    expect(controller.getSnapshot().phase).toBe("idle");
    expect(target.notices[0]!.tone).toBe("bad");
  });

  it("a second composer cannot start while one records", async () => {
    const { controller, owner } = setup();
    await controller.start(owner, new FakeTarget(), 0);
    expect(await controller.start({}, new FakeTarget(), 0)).toEqual({ kind: "busy" });
  });
});

describe("auto-send", () => {
  async function stopWith(
    final: string,
    settings: Partial<VoiceSettings>,
    edit?: (target: FakeTarget) => void,
  ) {
    const { native, controller, owner } = setup({ settings });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("partial");
    controller.stop(owner);
    native.transcript(final, true);
    edit?.(target);
    native.end("stopped");
    return target;
  }

  it("is off by default", async () => {
    expect((await stopWith("Ship it.", {})).sent).toEqual([]);
  });

  it("sends the final text when the user stopped and nothing changed", async () => {
    expect((await stopWith("Ship it.", { autoSend: true })).sent).toEqual(["Ship it."]);
  });

  it("never sends an empty result", async () => {
    expect((await stopWith("  ", { autoSend: true })).sent).toEqual([]);
  });

  it("never sends a draft the user changed after the transcript", async () => {
    const target = await stopWith("Ship it.", { autoSend: true }, (draft) => {
      draft.prose = `${draft.prose} more`;
    });
    expect(target.sent).toEqual([]);
  });

  it("never sends a partial: no final result, no send", async () => {
    const { native, controller, owner } = setup({ settings: { autoSend: true } });
    const target = new FakeTarget();
    await controller.start(owner, target, 0);
    native.transcript("partial only");
    controller.stop(owner);
    native.end("stopped");
    expect(target.sent).toEqual([]);
  });
});
