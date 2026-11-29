// @ts-check
const { withPodfile } = require("expo/config-plugins");

const MARKER = "use_expo_modules!";
const LINE =
  "  # noli-qr-scanner's hosted unit tests; the app target is unchanged.\n" +
  "  pod 'NoliQrScanner', :path => '../modules/noli-qr-scanner', :testspecs => ['Tests'], :appspecs => ['TestHost']\n";

/**
 * Declares the local NoliQrScanner pod with its `Tests` test spec before
 * `use_expo_modules!`, which then skips it as already added. CocoaPods adds a
 * `NoliQrScanner-Unit-Tests` scheme hosted by the pod's `TestHost` app spec,
 * so the scanner tests run without the other
 * Expo pods' test specs (as withNoliRuntimeTests does for the runtime).
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNoliQrScannerTests(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(LINE)) return modConfig;
    const index = contents.indexOf(MARKER);
    if (index === -1) throw new Error(`withNoliQrScannerTests: the Podfile has no ${MARKER}.`);
    const lineStart = contents.lastIndexOf("\n", index) + 1;
    modConfig.modResults.contents = contents.slice(0, lineStart) + LINE + contents.slice(lineStart);
    return modConfig;
  });
}

module.exports = withNoliQrScannerTests;
