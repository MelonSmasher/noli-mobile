// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-runtime's hosted unit tests (bun scripts/ios-runtime-tests.ts); the app target is unchanged.\n" +
  "  pod 'NoliRuntime', :path => '../modules/noli-runtime', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the local NoliRuntime pod with its `Tests` test spec before
 * `use_expo_modules!`, which then skips it as already added. CocoaPods adds a
 * `NoliRuntime-Unit-Tests` scheme hosted by the pod's `TestHost` app spec,
 * so the runtime tests run against the real NoliMesh library without the
 * other Expo pods' test specs and their dependencies.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNoliRuntimeTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withNoliRuntimeTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withNoliRuntimeTests;
