import { Platform } from "react-native";

import type { VoiceLanguage, VoiceSupport } from "../../../modules/noli-voice";
import type { NetworkConsent, VoiceSettings } from "./settings";

/**
 * How the next recording in a language would be recognized:
 * - `on_device`: on this phone (iOS `requiresOnDeviceRecognition`, Android's on-device recognizer).
 * - `network`: by Apple's or Google's servers; only after the user accepted the notice for the language.
 * - `consent`: only the network can recognize it and the user has not answered the notice:
 *   the microphone asks before any recording.
 * - `declined`: only the network can, and the user said no: voice is off for the language.
 * - `install`: on-device recognition needs the language pack installed in system settings
 *   (Android), and the network was not accepted.
 * - `unsupported`: no recognizer on the phone takes the language.
 */
export type VoiceEngine =
  | { readonly kind: "on_device"; readonly language: string }
  | { readonly kind: "network"; readonly language: string }
  | { readonly kind: "consent"; readonly language: string }
  | { readonly kind: "declined"; readonly language: string }
  | { readonly kind: "install"; readonly language: string }
  | { readonly kind: "unsupported"; readonly language: string };

/** Who recognizes network speech on this platform, for the notice. */
export const NETWORK_PROVIDER = Platform.OS === "ios" ? "Apple" : "Google";

/** The notice shown before the first network recording in a language. */
export function networkNotice(languageName: string): string {
  return (
    `Speech for ${languageName} is sent to ${NETWORK_PROVIDER} for recognition. ` +
    `This phone cannot recognize ${languageName} on the device. Noli never switches to ` +
    "network recognition on its own: you can change this in Settings → Voice."
  );
}

/** The supported entry for `tag`: exact, then case-insensitive, then the same language. */
export function findLanguage(support: VoiceSupport, tag: string): VoiceLanguage | null {
  const wanted = tag.replace("_", "-").toLowerCase();
  const exact = support.languages.find((entry) => entry.tag.toLowerCase() === wanted);
  if (exact) return exact;
  const base = wanted.split("-")[0];
  // The phone's language may carry a region the recognizer lists differently (en-GB, en-US).
  return support.languages.find((entry) => entry.tag.toLowerCase().split("-")[0] === base) ?? null;
}

/** The language a recording uses: the chosen one, or the phone's. */
export function chosenLanguage(settings: VoiceSettings, support: VoiceSupport): string {
  return settings.language ?? support.systemLanguage;
}

/**
 * The engine for `tag`. On-device always wins when the platform offers it;
 * `unknown` (Android 12) tries on-device, and a failure there says so rather
 * than falling back to the network.
 */
export function engineFor(
  support: VoiceSupport,
  tag: string,
  consent: Readonly<Record<string, NetworkConsent>>,
): VoiceEngine {
  const entry = findLanguage(support, tag);
  if (!support.available || !entry) return { kind: "unsupported", language: tag };
  const language = entry.tag;
  if (entry.onDevice === "installed" || entry.onDevice === "unknown")
    return { kind: "on_device", language };
  const answer = consent[language];
  if (entry.network && answer === "accepted") return { kind: "network", language };
  if (entry.onDevice === "not_installed") return { kind: "install", language };
  if (!entry.network) return { kind: "unsupported", language };
  return answer === "declined" ? { kind: "declined", language } : { kind: "consent", language };
}

/** The microphone shows for these: it can record now, or it asks the network question first. */
export function showsMicrophone(engine: VoiceEngine): boolean {
  return engine.kind === "on_device" || engine.kind === "network" || engine.kind === "consent";
}

/** Settings → Voice's line for a language. */
export function supportLabel(engine: VoiceEngine): string {
  switch (engine.kind) {
    case "on_device":
      return "On this phone";
    case "network":
      return `Sent to ${NETWORK_PROVIDER} (allowed)`;
    case "consent":
      return `Only by ${NETWORK_PROVIDER}'s servers: asks first`;
    case "declined":
      return `Only by ${NETWORK_PROVIDER}'s servers: off`;
    case "install":
      return "Install this language's offline speech pack in system settings";
    case "unsupported":
      return "Not available on this phone";
  }
}
