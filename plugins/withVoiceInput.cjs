// @ts-check
const { withInfoPlist, withPodfile } = require("expo/config-plugins");

/**
 * Voice input in the composer: the iOS purpose strings the
 * system shows when dictation first asks for the microphone and for speech
 * recognition, and noli-voice's hosted unit tests.
 *
 * Android needs no app change: modules/noli-voice's library manifest
 * requests RECORD_AUDIO and declares the RecognitionService query that lets
 * the app see the phone's recognizers (package visibility, API 30+).
 *
 * @type {import("expo/config-plugins").ConfigPlugin<{ microphone: string, speech: string }>}
 */
function withVoiceInput(config, { microphone, speech }) {
  if (!microphone || !speech) throw new Error("withVoiceInput: both purpose strings are required.");
  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults.NSMicrophoneUsageDescription = microphone;
    modConfig.modResults.NSSpeechRecognitionUsageDescription = speech;
    return modConfig;
  });
  return withVoiceTests(config);
}

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-voice's hosted unit tests (NoliVoice-Unit-Tests); the app target is unchanged.\n" +
  "  pod 'NoliVoice', :path => '../modules/noli-voice', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the local NoliVoice pod with its `Tests` test spec before
 * `use_expo_modules!` (as withRadioAudio does for NoliRadio), which adds a
 * `NoliVoice-Unit-Tests` scheme hosted by the pod's `TestHost` app.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withVoiceTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withVoiceInput: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withVoiceInput;
