// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # react-native-worklets' unit tests (from our patch); the app target is unchanged.\n" +
  "  pod 'RNWorklets', :path => '../node_modules/react-native-worklets', :testspecs => ['Tests']\n";

/**
 * Declares the RNWorklets pod with its `Tests` test spec (added by
 * patches/react-native-worklets@0.13.0.patch) before `use_expo_modules!`, like
 * withMenuTests. CocoaPods adds an `RNWorklets-Unit-Tests` scheme: a runtime
 * created at a dead runtime's address is never handed, and never releases,
 * the dead runtime's values.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withWorkletsTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withWorkletsTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withWorkletsTests;
