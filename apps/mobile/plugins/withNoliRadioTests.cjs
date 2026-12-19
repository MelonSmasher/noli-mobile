// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-radio's hosted unit tests; the app target is unchanged.\n" +
  "  pod 'NoliRadio', :path => '../modules/noli-radio', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the NoliRadio pod with its `Tests` test spec before `use_expo_modules!`, so CocoaPods adds
 * a `NoliRadio-Unit-Tests` scheme hosted by the pod's `TestHost` app spec. The app is unchanged.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNoliRadioTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withNoliRadioTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withNoliRadioTests;
