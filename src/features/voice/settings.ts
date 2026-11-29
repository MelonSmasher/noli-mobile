import type { TextFile } from "../../appearance/store";

/** Toggle: tap to start, tap to stop (default). Push: hold to talk (desktop's two modes). */
export type VoiceMode = "toggle" | "push";

/** The user's answer to the network-recognition notice for one language. */
export type NetworkConsent = "accepted" | "declined";

/** Settings → Voice, per device (`voice.json`, never synced). */
export interface VoiceSettings {
  /** The composer shows the microphone (when a recognizer can take the language). */
  readonly enabled: boolean;
  /** BCP 47 tag, or null to follow the phone's language. */
  readonly language: string | null;
  readonly mode: VoiceMode;
  /** Send the draft when an explicitly stopped recording's final text arrives (desktop: off). */
  readonly autoSend: boolean;
  /**
   * Answers to "Speech for this language is sent to Apple/Google", by
   * language tag. A language without an answer never records over the network.
   */
  readonly network: Readonly<Record<string, NetworkConsent>>;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: true,
  language: null,
  mode: "toggle",
  autoSend: false,
  network: {},
};

const FORMAT = 1;
export const MAX_VOICE_SETTINGS_BYTES = 64 * 1024;
const TAG = /^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$/;

/** A plausible BCP 47 tag (what the platforms list), or null. */
export function cleanTag(value: unknown): string | null {
  return typeof value === "string" && value.length <= 35 && TAG.test(value) ? value : null;
}

function cleanConsent(value: unknown): Record<string, NetworkConsent> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const consent: Record<string, NetworkConsent> = {};
  for (const [tag, answer] of Object.entries(value)) {
    if (cleanTag(tag) !== null && (answer === "accepted" || answer === "declined"))
      consent[tag] = answer;
  }
  return consent;
}

/** Settings from `voice.json`; anything missing or malformed takes its default. */
export function parseVoiceSettings(text: string | null): VoiceSettings {
  if (text === null || text.length > MAX_VOICE_SETTINGS_BYTES) return DEFAULT_VOICE_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
  if (typeof value !== "object" || value === null) return DEFAULT_VOICE_SETTINGS;
  const stored = value as Record<string, unknown>;
  if (stored.format !== FORMAT) return DEFAULT_VOICE_SETTINGS;
  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : DEFAULT_VOICE_SETTINGS.enabled,
    language: cleanTag(stored.language),
    mode: stored.mode === "push" ? "push" : "toggle",
    autoSend: stored.autoSend === true,
    network: cleanConsent(stored.network),
  };
}

/**
 * Reads `voice.json` once and writes every change through. A failed read or
 * write is reported and voice keeps working from memory (as the radio does).
 */
export class VoiceSettingsStore {
  private current: VoiceSettings;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly file: TextFile,
    private readonly report: (message: string, error: unknown) => void = console.warn,
  ) {
    let text: string | null = null;
    try {
      text = file.read();
    } catch (error) {
      report("Voice settings could not be read; using defaults", error);
    }
    this.current = parseVoiceSettings(text);
  }

  readonly get = (): VoiceSettings => this.current;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(change: Partial<VoiceSettings>): void {
    this.current = { ...this.current, ...change };
    try {
      this.file.write(JSON.stringify({ format: FORMAT, ...this.current }));
    } catch (error) {
      this.report("Voice settings could not be saved", error);
    }
    for (const listener of [...this.listeners]) listener();
  }

  /** Records the answer to the network notice for `language`. */
  setNetworkConsent(language: string, consent: NetworkConsent | null): void {
    const network = { ...this.current.network };
    if (consent === null) delete network[language];
    else network[language] = consent;
    this.update({ network });
  }
}
