// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-vault's hosted unit tests (README: Native runtime checks); the app target is unchanged.\n" +
  "  pod 'NoliVault', :path => '../modules/noli-vault', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the local NoliVault pod with its `Tests` test spec before
 * `use_expo_modules!`, like withNoliRuntimeTests: CocoaPods adds a
 * `NoliVault-Unit-Tests` scheme hosted by the pod's `TestHost` app spec, which
 * runs the vault against expo-sqlite's SQLCipher and the simulator Keychain.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNoliVaultTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withNoliVaultTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withNoliVaultTests;
