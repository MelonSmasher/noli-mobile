// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # @react-native-menu/menu's unit tests (from our patch); the app target is unchanged.\n" +
  "  pod 'react-native-menu', :path => '../node_modules/@react-native-menu/menu', :testspecs => ['Tests']\n";

/**
 * Declares the react-native-menu pod with its `Tests` test spec (added by
 * patches/@react-native-menu%2Fmenu@2.0.0.patch) before `use_expo_modules!`,
 * whose autolinking then skips it as already added. CocoaPods adds a
 * `react-native-menu-Unit-Tests` scheme: the long-press menu leaves taps to
 * the content it wraps.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withMenuTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withMenuTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withMenuTests;
