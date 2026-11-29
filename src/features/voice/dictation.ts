import type {
  NoliVoiceNativeModule,
  VoiceEndEvent,
  VoiceErrorCode,
  VoicePermissions,
  VoiceSupport,
} from "../../../modules/noli-voice";
import { setDictationRecording } from "../radio/recording-signal";
import { chosenLanguage, engineFor, NETWORK_PROVIDER, type VoiceEngine } from "./engine";
import type { VoiceSettingsStore } from "./settings";
import { locateSpan, openSpan, removeSpan, writeSpan, type Span } from "./span";

/** The longest recording (desktop `dictation.rs` `MAX_SECONDS`). */
export const MAX_RECORDING_MS = 120_000;

/** The native calls the controller makes (`modules/noli-voice`). */
export type VoiceNative = Pick<
  NoliVoiceNativeModule,
  | "support"
  | "permissions"
  | "requestPermissions"
  | "start"
  | "stop"
  | "cancel"
  | "setKeepSessionActive"
  | "addListener"
>;

/** The composer a recording writes into: the draft's prose, outside of React. */
export interface DictationTarget {
  /** The prose as it is now (the draft, read ahead of rendering). */
  read(): string;
  /** Replaces the prose; `caret` is where the transcript ends. */
  write(prose: string, caret: number): void;
  /** Auto-send: the draft's prose is `prose`; the composer applies its own Send checks. */
  send(prose: string): void;
  /** A notice for the composer's message dock. */
  notify(message: string, tone: "bad" | "info"): void;
}

export type DictationPhase = "idle" | "starting" | "recording" | "finishing";

export interface DictationSnapshot {
  readonly phase: DictationPhase;
  /** The composer that owns the recording (its hook's token), or null. */
  readonly owner: object | null;
  /** How the current recording is recognized. */
  readonly engine: "on_device" | "network" | null;
  /** When the recording started (`clock.now()`), for the elapsed time. */
  readonly startedAt: number | null;
  /** The platform's languages, once loaded; null until then or when loading failed. */
  readonly support: VoiceSupport | null;
}

export type StartOutcome =
  | { readonly kind: "started" }
  /** Cancelled (or ended) while the microphone was opening. */
  | { readonly kind: "cancelled" }
  /** Only the network can recognize the language: show the notice; nothing was recorded. */
  | { readonly kind: "consent"; readonly language: string }
  | { readonly kind: "denied"; readonly canAskAgain: boolean }
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "busy" }
  | { readonly kind: "failed"; readonly message: string };

export interface DictationClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Whether the radio is playing (so iOS keeps the audio session active), and its changes. */
export interface RadioAudio {
  holdsAudio(): boolean;
  subscribe(listener: () => void): () => void;
}

export interface DictationDependencies {
  /** Resolved on first use (`loadNoliVoice`), never while rendering. */
  readonly native: () => VoiceNative;
  readonly settings: VoiceSettingsStore;
  readonly clock: DictationClock;
  readonly radio: RadioAudio;
  readonly haptic: (moment: "dictationStart" | "dictationStop") => void;
}

interface Recording {
  readonly owner: object;
  readonly target: DictationTarget;
  /** The native session, once `start` resolved. */
  session: number | null;
  span: Span;
  /** The user edited the transcript: it is theirs, nothing more is written. */
  detached: boolean;
  /** Stop was asked for while the microphone was still opening. */
  stopRequested: boolean;
  /** This stop came from the user (button, release), not a limit, the app or the system. */
  explicit: boolean;
  /** The auto-send setting when recording started (desktop: both it and the current one must hold). */
  readonly autoSend: boolean;
  /** Why the controller stopped it (the limit or the app leaving the foreground). */
  stopNotice: string | null;
  finalText: string | null;
  limitTimer: unknown;
  unsubscribeRadio: (() => void) | null;
}

/** The engines a recording can use now. */
type Recognizing = Extract<VoiceEngine, { readonly kind: "on_device" | "network" }>;

const EMPTY: DictationSnapshot = {
  phase: "idle",
  owner: null,
  engine: null,
  startedAt: null,
  support: null,
};

const LIMIT_NOTICE = "Dictation stopped at the 2-minute limit. Your text is in the draft.";

/** Plain words for a native failure. */
export function failureMessage(code: VoiceErrorCode | null, message: string | null): string {
  switch (code) {
    case "on_device_unavailable":
      return "This phone can no longer recognize the language on the device. Check Settings → Voice.";
    case "language_unsupported":
      return "The phone's speech recognizer does not support this language.";
    case "permission":
      return "Dictation needs microphone and speech recognition access.";
    case "busy":
      return "The microphone is in use by another app.";
    case "audio":
      return "The microphone could not be opened.";
    case "network":
      return `Dictation could not reach ${NETWORK_PROVIDER}'s speech service.`;
    case "no_recognizer":
      return "This phone has no speech recognizer.";
    default:
      return message ? `Dictation failed: ${message}` : "Dictation failed.";
  }
}

function endNotice(event: VoiceEndEvent): { message: string; tone: "bad" | "info" } | null {
  switch (event.reason) {
    case "limit":
      return { message: LIMIT_NOTICE, tone: "info" };
    case "interrupted":
      return {
        message: "Dictation stopped: a call or another app took the microphone.",
        tone: "info",
      };
    case "route":
      return { message: "Dictation stopped: the microphone was disconnected.", tone: "info" };
    case "background":
      return { message: "Dictation stopped when Noli left the screen.", tone: "info" };
    case "error":
      return { message: failureMessage(event.code, event.message), tone: "bad" };
    default:
      return null;
  }
}

function granted(permissions: VoicePermissions): boolean {
  return permissions.microphone === "granted" && permissions.speech === "granted";
}

function errorCode(error: unknown): VoiceErrorCode | null {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" ? (code as VoiceErrorCode) : null;
}

/**
 * The process's one dictation: the platform recognizer has
 * one microphone session, and the composer that started it owns it. It
 * writes the live transcript into the owner's draft as a provisional span
 * (`span.ts`), raises the radio's ducking signal while the microphone is
 * open, stops at 120 s, and never sends unless the user stopped the
 * recording, auto-send is on and the final text is in the draft unchanged.
 */
export class DictationController {
  private snapshot: DictationSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<(level: number) => void>();
  private recording: Recording | null = null;
  /**
   * Transcript and end events the native side sent before `start` resolved
   * here (its events and its promise reach JavaScript separately); replayed
   * once the session number is known.
   */
  private early: (() => void)[] = [];
  private nativeModule: VoiceNative | null = null;
  private supportLoad: Promise<VoiceSupport | null> | null = null;
  /** A `start` is checking the language and permissions. */
  private preparing = false;

  constructor(private readonly deps: DictationDependencies) {}

  /** The controller's clock (the strip's elapsed time uses the same one as `startedAt`). */
  readonly now = (): number => this.deps.clock.now();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): DictationSnapshot => this.snapshot;

  /** The input level (0–1) while recording; the meter subscribes, nothing else re-renders. */
  subscribeLevel(listener: (level: number) => void): () => void {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  }

  get settings(): VoiceSettingsStore {
    return this.deps.settings;
  }

  private set(change: Partial<DictationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  private native(): VoiceNative {
    if (this.nativeModule) return this.nativeModule;
    const native = this.deps.native();
    // Events before `start` resolved belong to the session it is opening.
    const opening = (recording: Recording): boolean =>
      recording.session === null && this.snapshot.phase === "starting";
    native.addListener("onTranscript", (event) => {
      const recording = this.recording;
      if (!recording) return;
      if (opening(recording)) {
        this.early.push(() => this.transcript(recording, event.session, event.text, event.final));
        return;
      }
      this.transcript(recording, event.session, event.text, event.final);
    });
    native.addListener("onLevel", (event) => {
      if (!this.recording || event.session !== this.recording.session) return;
      for (const listener of [...this.levelListeners]) listener(event.level);
    });
    native.addListener("onEnd", (event) => {
      const recording = this.recording;
      if (!recording) return;
      if (opening(recording)) {
        this.early.push(() => {
          if (this.recording === recording && event.session === recording.session)
            this.finish(recording, event);
        });
        return;
      }
      if (event.session === recording.session) this.finish(recording, event);
    });
    this.nativeModule = native;
    return native;
  }

  /**
   * The platform's languages, loaded once (and again with `refresh`, when the
   * app returns to the foreground or Settings → Voice opens).
   */
  loadSupport(refresh = false): Promise<VoiceSupport | null> {
    if (this.supportLoad && !refresh) return this.supportLoad;
    const load = this.native()
      .support()
      .then(
        (support) => {
          if (this.supportLoad === load) this.set({ support });
          return support;
        },
        () => null,
      );
    this.supportLoad = load;
    return load;
  }

  /** The microphone and speech permissions as they are now (Settings → Voice); null when unreadable. */
  permissions(): Promise<VoicePermissions | null> {
    return this.native()
      .permissions()
      .catch(() => null);
  }

  /** Shows the system prompts still undecided (Settings → Voice); null when that failed. */
  requestPermissions(): Promise<VoicePermissions | null> {
    return this.native()
      .requestPermissions()
      .catch(() => null);
  }

  /** The engine the next recording would use, or null before the languages load. */
  engine(): VoiceEngine | null {
    const support = this.snapshot.support;
    if (!support) return null;
    const settings = this.deps.settings.get();
    return engineFor(support, chosenLanguage(settings, support), settings.network);
  }

  /** The engine and granted permissions a recording needs, or why it cannot start. */
  private async prepare(): Promise<{ readonly engine: Recognizing } | StartOutcome> {
    if (!this.deps.settings.get().enabled)
      return { kind: "unavailable", message: "Voice input is off." };
    const support = this.snapshot.support ?? (await this.loadSupport());
    if (!support) return { kind: "unavailable", message: "Speech recognition is unavailable." };
    const settings = this.deps.settings.get();
    const engine = engineFor(support, chosenLanguage(settings, support), settings.network);
    switch (engine.kind) {
      case "on_device":
      case "network":
        break;
      case "consent":
        return { kind: "consent", language: engine.language };
      case "declined":
        return {
          kind: "unavailable",
          message:
            "Voice is off for this language. Settings → Voice can allow network recognition.",
        };
      case "install":
        return {
          kind: "unavailable",
          message:
            "Install this language's offline speech pack in system settings, or choose another language in Settings → Voice.",
        };
      case "unsupported":
        return { kind: "unavailable", message: "This phone cannot recognize the chosen language." };
    }
    const native = this.native();
    let permissions: VoicePermissions;
    try {
      permissions = await native.permissions();
      if (!granted(permissions) && permissions.canAskAgain)
        permissions = await native.requestPermissions();
    } catch (error) {
      return { kind: "failed", message: failureMessage(errorCode(error), String(error)) };
    }
    if (!granted(permissions)) return { kind: "denied", canAskAgain: permissions.canAskAgain };
    return { engine };
  }

  /**
   * Starts recording into `target` at `caret`. Nothing is recorded, and the
   * radio is not ducked, unless the language may be recognized now and the
   * microphone and speech permissions are granted. `stillWanted` is asked
   * after the permission prompts: a push-to-talk button released meanwhile
   * starts nothing.
   */
  async start(
    owner: object,
    target: DictationTarget,
    caret: number,
    stillWanted: () => boolean = () => true,
  ): Promise<StartOutcome> {
    if (this.recording || this.preparing) return { kind: "busy" };
    this.preparing = true;
    let ready: { readonly engine: Recognizing } | StartOutcome;
    try {
      ready = await this.prepare();
    } finally {
      this.preparing = false;
    }
    if (!("engine" in ready)) return ready;
    const { engine } = ready;
    if (this.recording) return { kind: "busy" };
    if (!stillWanted()) return { kind: "cancelled" };
    const native = this.native();

    const recording: Recording = {
      owner,
      target,
      session: null,
      span: openSpan(target.read(), caret),
      detached: false,
      stopRequested: false,
      explicit: false,
      autoSend: this.deps.settings.get().autoSend,
      stopNotice: null,
      finalText: null,
      limitTimer: null,
      unsubscribeRadio: null,
    };
    this.recording = recording;
    this.set({
      phase: "starting",
      owner,
      engine: engine.kind,
      startedAt: this.deps.clock.now(),
    });
    setDictationRecording(true);
    this.deps.haptic("dictationStart");
    let session: number;
    try {
      session = await native.start({
        language: engine.language,
        onDevice: engine.kind === "on_device",
        maxMs: MAX_RECORDING_MS,
        keepSessionActive: this.deps.radio.holdsAudio(),
      });
    } catch (error) {
      if (this.recording !== recording) return { kind: "cancelled" };
      this.reset();
      const code = errorCode(error);
      // A language pack removed since the list loaded: the list is stale.
      if (code === "on_device_unavailable") void this.loadSupport(true);
      if (code === "permission") return { kind: "denied", canAskAgain: false };
      return {
        kind: "failed",
        message: failureMessage(code, error instanceof Error ? error.message : String(error)),
      };
    }
    if (this.recording !== recording) {
      // Cancelled while the microphone opened.
      native.cancel(session);
      return { kind: "cancelled" };
    }
    recording.session = session;
    recording.limitTimer = this.deps.clock.setTimeout(() => {
      if (this.recording !== recording) return;
      recording.stopNotice = LIMIT_NOTICE;
      this.stop(owner, false);
    }, MAX_RECORDING_MS);
    recording.unsubscribeRadio = this.deps.radio.subscribe(() =>
      native.setKeepSessionActive(this.deps.radio.holdsAudio()),
    );
    this.set({ phase: "recording" });
    const early = this.early;
    this.early = [];
    for (const replay of early) replay();
    if (this.recording !== recording) return { kind: "started" };
    if (recording.stopRequested) this.stop(owner, recording.explicit);
    return { kind: "started" };
  }

  /**
   * Ends the recording and keeps its text: the final transcript replaces the
   * span when it arrives. `explicit` is the user's stop (the only one that
   * may auto-send).
   */
  stop(owner: object, explicit = true): void {
    const recording = this.recording;
    if (!recording || recording.owner !== owner) return;
    // Only the user's stops may auto-send; any other stop (the limit, the app
    // leaving the foreground, the composer closing) revokes that, even one
    // that comes while an earlier stop awaits the final result.
    const userStop = explicit && (!recording.stopRequested || recording.explicit);
    if (this.snapshot.phase === "starting") {
      recording.stopRequested = true;
      recording.explicit = userStop;
      return;
    }
    if (this.snapshot.phase === "finishing") {
      if (!explicit) recording.explicit = false;
      return;
    }
    if (this.snapshot.phase !== "recording" || recording.session === null) return;
    recording.explicit = explicit;
    this.clearLimit(recording);
    this.set({ phase: "finishing" });
    setDictationRecording(false);
    this.deps.haptic("dictationStop");
    this.native().stop(recording.session);
  }

  /** Ends the recording and takes its transcript back out of the draft. */
  cancel(owner: object): void {
    const recording = this.recording;
    if (!recording || recording.owner !== owner) return;
    if (!recording.detached) {
      const current = recording.target.read();
      const prose = removeSpan(recording.span, current);
      if (prose !== null) recording.target.write(prose, recording.span.start);
    }
    const session = recording.session;
    const wasRecording = this.snapshot.phase === "recording";
    this.reset();
    if (wasRecording) this.deps.haptic("dictationStop");
    if (session !== null) this.native().cancel(session);
  }

  /**
   * The app left the foreground (the native side stops too): the text so far
   * stays, and the recording never auto-sends.
   */
  background(): void {
    const recording = this.recording;
    if (!recording) return;
    recording.stopNotice = "Dictation stopped when Noli left the screen.";
    this.stop(recording.owner, false);
  }

  private transcript(recording: Recording, session: number, text: string, final: boolean): void {
    if (this.recording !== recording || session !== recording.session) return;
    if (final) recording.finalText = text;
    this.apply(recording, text);
  }

  private apply(recording: Recording, transcript: string): void {
    if (recording.detached) return;
    const current = recording.target.read();
    if (locateSpan(recording.span, current) === null) {
      // The user edited the transcript (or the draft was replaced): it is theirs now.
      recording.detached = true;
      return;
    }
    const write = writeSpan(recording.span, current, transcript);
    if (!write) return;
    recording.span = write.span;
    recording.target.write(write.prose, write.caret);
  }

  private finish(recording: Recording, event: VoiceEndEvent): void {
    if (event.reason === "cancelled") {
      // `cancel()` lets go of the recording before the native side reports
      // it, so a cancel reaching here came from the native side itself (the
      // voice module torn down while JavaScript and the radio live on): the
      // microphone is closed, so the recording ends here too, keeping its
      // text, lowering the duck and releasing the radio's hold. Never sent.
      const haptic = this.snapshot.phase === "recording";
      this.reset();
      if (haptic) this.deps.haptic("dictationStop");
      recording.target.notify("Dictation stopped.", "info");
      return;
    }
    const explicit = recording.explicit && event.reason === "stopped";
    const notice =
      event.reason === "stopped" && recording.stopNotice
        ? { message: recording.stopNotice, tone: "info" as const }
        : endNotice(event);
    const send =
      explicit &&
      recording.autoSend &&
      this.deps.settings.get().autoSend &&
      !recording.detached &&
      recording.finalText !== null &&
      recording.finalText.trim() !== "" &&
      recording.target.read() === recording.span.written;
    const prose = recording.span.written;
    const haptic = this.snapshot.phase === "recording";
    this.reset();
    if (haptic) this.deps.haptic("dictationStop");
    if (notice) recording.target.notify(notice.message, notice.tone);
    if (send) recording.target.send(prose);
  }

  private clearLimit(recording: Recording): void {
    if (recording.limitTimer !== null) this.deps.clock.clearTimeout(recording.limitTimer);
    recording.limitTimer = null;
  }

  private reset(): void {
    const recording = this.recording;
    if (recording) {
      this.clearLimit(recording);
      recording.unsubscribeRadio?.();
    }
    this.recording = null;
    this.early = [];
    setDictationRecording(false);
    this.set({ phase: "idle", owner: null, engine: null, startedAt: null });
  }
}
