import type {
  VoiceEndEvent,
  VoicePermissions,
  VoiceStartOptions,
  VoiceSupport,
} from "../../../../modules/noli-voice";
import { memoryFile } from "../../radio/__fixtures__/network";
import { DictationController, type RadioAudio, type VoiceNative } from "../dictation";
import { VoiceSettingsStore, type VoiceSettings } from "../settings";

/** English on the device, French only over the network, German's pack not installed. */
export const SUPPORT: VoiceSupport = {
  available: true,
  systemLanguage: "en-US",
  languages: [
    { tag: "en-US", name: "English (US)", onDevice: "installed", network: true },
    { tag: "fr-FR", name: "French (France)", onDevice: "none", network: true },
    { tag: "de-DE", name: "German (Germany)", onDevice: "not_installed", network: true },
  ],
};

export const GRANTED: VoicePermissions = {
  microphone: "granted",
  speech: "granted",
  canAskAgain: true,
};

type Listener = (event: never) => void;

/** The native module as the controller sees it, recording every call (tests only). */
export class FakeNative {
  readonly listeners = new Map<string, Listener[]>();
  readonly starts: VoiceStartOptions[] = [];
  readonly stops: number[] = [];
  readonly cancels: number[] = [];
  readonly keeps: boolean[] = [];
  permissionsResult: VoicePermissions = GRANTED;
  requestResult: VoicePermissions = GRANTED;
  requested = 0;
  startError: { code: string; message: string } | null = null;
  /** Resolves `start` later when set (the microphone opening). */
  hold: Promise<void> | null = null;
  private session = 0;

  constructor(private readonly languages: VoiceSupport = SUPPORT) {}

  support = async (): Promise<VoiceSupport> => this.languages;
  /** Resolves `permissions` later when set (the system prompt is showing). */
  permissionsHold: Promise<void> | null = null;
  permissions = async (): Promise<VoicePermissions> => {
    if (this.permissionsHold) await this.permissionsHold;
    return this.permissionsResult;
  };
  requestPermissions = async (): Promise<VoicePermissions> => {
    this.requested++;
    return this.requestResult;
  };
  start = async (options: VoiceStartOptions): Promise<number> => {
    this.starts.push(options);
    if (this.hold) await this.hold;
    if (this.startError) throw Object.assign(new Error(this.startError.message), this.startError);
    return ++this.session;
  };
  stop = (session: number) => void this.stops.push(session);
  cancel = (session: number) => void this.cancels.push(session);
  setKeepSessionActive = (keep: boolean) => void this.keeps.push(keep);
  addListener = (name: string, listener: Listener) => {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
    return { remove: () => undefined };
  };

  emit(name: "onTranscript" | "onLevel" | "onEnd", event: object): void {
    for (const listener of this.listeners.get(name) ?? []) listener(event as never);
  }

  transcript(text: string, final = false, session = this.session): void {
    this.emit("onTranscript", { session, text, final });
  }

  end(reason: VoiceEndEvent["reason"], session = this.session, code: string | null = null): void {
    this.emit("onEnd", { session, reason, code, message: null });
  }
}

export const DEFAULT_VOICE: VoiceSettings = {
  enabled: true,
  language: null,
  mode: "toggle",
  autoSend: false,
  network: {},
};

/** A controller over a fake native module, in-memory settings and Jest's timers. */
export function testDictation(
  options: { settings?: Partial<VoiceSettings>; radio?: RadioAudio; native?: FakeNative } = {},
) {
  const native = options.native ?? new FakeNative();
  const settings = new VoiceSettingsStore(
    memoryFile(JSON.stringify({ format: 1, ...DEFAULT_VOICE, ...options.settings })),
  );
  const haptics: string[] = [];
  const controller = new DictationController({
    native: () => native as unknown as VoiceNative,
    settings,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    radio: options.radio ?? { holdsAudio: () => false, subscribe: () => () => undefined },
    haptic: (moment) => void haptics.push(moment),
  });
  return { native, settings, controller, owner: {}, haptics };
}
