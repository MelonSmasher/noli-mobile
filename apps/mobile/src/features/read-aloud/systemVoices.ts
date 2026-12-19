/** The fields of an expo-speech voice that choosing one reads. */
export interface SystemVoice {
  readonly identifier: string;
  readonly language: string;
  readonly quality: string;
  /** Android, from patches/expo-speech@58.0.4.patch: the voice needs the network to speak. */
  readonly requiresNetwork?: boolean;
}

/**
 * The system voices read aloud may use: on Android only those the patch marks as speaking on the
 * phone, since any other could send the reply text off it (section 10.1 of .noli-port/PORT-PLAN.md).
 * A voice without the flag counts as needing the network. iOS voices all speak on the device.
 */
export function usableSystemVoices<Voice extends SystemVoice>(
  voices: ReadonlyArray<Voice>,
  os: string,
): ReadonlyArray<Voice> {
  return os === "android" ? voices.filter((voice) => voice.requiresNetwork === false) : voices;
}

// Java's Locale still reports these retired codes on some Android versions.
const RETIRED_LANGUAGES: Readonly<Record<string, string>> = { iw: "he", in: "id", ji: "yi" };

/**
 * A tag's language and region only: no script, no extensions (Android 14 adds `-u-mu-celsius` and
 * the like), with retired language codes mapped to current ones.
 */
export function languageAndRegion(tag: string): { language: string; region: string | null } {
  const subtags = tag.toLowerCase().replaceAll("_", "-").split("-");
  const end = subtags.findIndex((subtag, index) => index > 0 && subtag.length === 1);
  const [language = "", ...rest] = end === -1 ? subtags : subtags.slice(0, end);
  return {
    language: RETIRED_LANGUAGES[language] ?? language,
    region: rest.find((subtag) => /^(?:[a-z]{2}|\d{3})$/.test(subtag)) ?? null,
  };
}

/**
 * The voice to read with: the chosen one when usable, in whatever language, since the user picked
 * it. Otherwise iOS takes the system default (""), and Android the best usable voice for `language`
 * (same region, then same language, enhanced first), or null: the engine's default may be online.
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
  const wanted = languageAndRegion(language);
  const rank = (voice: SystemVoice) =>
    (languageAndRegion(voice.language).region === wanted.region ? 0 : 2) +
    (voice.quality === "Enhanced" ? 0 : 1);
  const [best] = usable
    .filter((voice) => languageAndRegion(voice.language).language === wanted.language)
    .sort(
      (left, right) => rank(left) - rank(right) || left.identifier.localeCompare(right.identifier),
    );
  return best?.identifier ?? null;
}
