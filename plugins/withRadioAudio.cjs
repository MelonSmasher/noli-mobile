// @ts-check
const { withInfoPlist, withPodfile } = require("expo/config-plugins");

/**
 * The radio's background playback: iOS `UIBackgroundModes`
 * `audio`, so AVPlayer keeps playing with the app in the background or the
 * screen locked, with Now Playing and remote commands. Other background modes
 * are kept; nothing else is added (no fetch or remote-notification mode).
 *
 * Android needs no app change: modules/noli-radio's library manifest declares
 * its MediaSessionService with `foregroundServiceType="mediaPlayback"` and the
 * FOREGROUND_SERVICE, FOREGROUND_SERVICE_MEDIA_PLAYBACK and WAKE_LOCK
 * permissions, merged into the app.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withRadioAudio(config) {
  config = withInfoPlist(config, (modConfig) => {
    const modes = modConfig.modResults.UIBackgroundModes;
    const current = Array.isArray(modes) ? modes : [];
    if (!current.includes("audio")) {
      modConfig.modResults.UIBackgroundModes = [...current, "audio"];
    }
    return modConfig;
  });
  return withRadioTests(config);
}

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-radio's hosted unit tests (NoliRadio-Unit-Tests); the app target is unchanged.\n" +
  "  pod 'NoliRadio', :path => '../modules/noli-radio', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the local NoliRadio pod with its `Tests` test spec before
 * `use_expo_modules!` (as withNoliRuntimeTests does for NoliRuntime), which
 * adds a `NoliRadio-Unit-Tests` scheme hosted by the pod's `TestHost` app.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withRadioTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withRadioAudio: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withRadioAudio;
