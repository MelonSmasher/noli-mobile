/** The fields of an expo-speech voice that choosing one reads. */
export interface SystemVoice {
  readonly identifier: string;
  readonly language: string;
  readonly quality: string;
  /** Android, from patches/expo-speech@58.0.4.patch: the voice needs the network to speak. */
  readonly requiresNetwork?: boolean;
}

/**
 * The system voices read aloud may use. On Android, only voices that speak on the phone: a voice
 * that needs the network, or one whose data is not installed, would send the reply text to the
 * engine's servers (section 10.1 of .noli-port/PORT-PLAN.md). A voice without the flag counts as
 * needing the network. iOS voices all speak on the device.
 */
export function usableSystemVoices<Voice extends SystemVoice>(
  voices: ReadonlyArray<Voice>,
  os: string,
): ReadonlyArray<Voice> {
  return os === "android" ? voices.filter((voice) => voice.requiresNetwork === false) : voices;
}

const normalized = (tag: string) => tag.toLowerCase().replaceAll("_", "-");
const primaryLanguage = (tag: string) => normalized(tag).split("-")[0];

/**
 * The voice to read with: the chosen one when it is usable. Otherwise iOS takes the system
 * default (""), and Android the best usable voice for `language`: its exact tag before the same
 * language, an enhanced voice first. Null on Android when no usable voice reads the language, since
 * the engine's own default may be a network voice.
 */
export function systemVoiceFor(
  voices: ReadonlyArray<SystemVoice>,
  os: string,
  chosen: string,
  language: string,
): string | null {
  const usable = usableSystemVoices(voices, os);
  if (chosen && usable.some((voice) => voice.identifier === chosen)) return chosen;
  if (os !== "android") return "";
  const rank = (voice: SystemVoice) =>
    (normalized(voice.language) === normalized(language) ? 0 : 2) +
    (voice.quality === "Enhanced" ? 0 : 1);
  const [best] = usable
    .filter((voice) => primaryLanguage(voice.language) === primaryLanguage(language))
    .sort(
      (left, right) => rank(left) - rank(right) || left.identifier.localeCompare(right.identifier),
    );
  return best?.identifier ?? null;
}
