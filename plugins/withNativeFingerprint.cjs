// @ts-check
const fs = require("node:fs");
const path = require("node:path");

const { withAndroidManifest, withInfoPlist } = require("expo/config-plugins");
const { createFingerprintAsync } = require("expo/fingerprint");

/** Key read by scripts/native-client.ts from the installed Info.plist / manifest. */
const KEY = "NOLI_NATIVE_FINGERPRINT";
/** Must match NATIVE_FINGERPRINT_FILE in app.config.ts. */
const FILE = "noli-native-fingerprint.json";

/**
 * Embeds the @expo/fingerprint hash of this project's native inputs into the
 * generated native project. The generated directories are gitignored, so the
 * fingerprint never includes its own output; fingerprint.config.js decides
 * which inputs count.
 *
 * Introspection (`expo config --type introspect`) resolves the same hash into
 * the Info.plist / manifest it reports but writes nothing: Expo never writes
 * native files in that mode, and ios/ or android/ need not exist.
 *
 * @param {import("expo/config-plugins").ModProps} modRequest
 * @param {"ios" | "android"} platform
 */
async function computeAndRecord(modRequest, platform) {
  const { projectRoot, platformProjectRoot, introspect } = modRequest;
  // realpath: @expo/fingerprint compares paths with `git rev-parse --show-toplevel`,
  // which resolves symlinks (macOS /tmp -> /private/tmp). Through a symlinked
  // root it cannot see that ios/ and android/ are gitignored and hashes them.
  const fingerprint = await createFingerprintAsync(fs.realpathSync(projectRoot), {
    platforms: [platform],
    silent: true,
  });
  if (!/^[a-f0-9]{40,64}$/.test(fingerprint.hash)) {
    throw new Error(
      `@expo/fingerprint returned an unexpected ${platform} hash: ${fingerprint.hash}`,
    );
  }
  if (!introspect) {
    fs.writeFileSync(
      path.join(platformProjectRoot, FILE),
      `${JSON.stringify({ platform, hash: fingerprint.hash })}\n`,
    );
  }
  return fingerprint.hash;
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withNativeFingerprint(config) {
  config = withInfoPlist(config, async (modConfig) => {
    modConfig.modResults[KEY] = await computeAndRecord(modConfig.modRequest, "ios");
    return modConfig;
  });
  return withAndroidManifest(config, async (modConfig) => {
    const hash = await computeAndRecord(modConfig.modRequest, "android");
    const application = modConfig.modResults.manifest.application?.[0];
    if (!application) throw new Error("AndroidManifest.xml has no <application> element.");
    application["meta-data"] = (application["meta-data"] ?? []).filter(
      (entry) => entry.$["android:name"] !== KEY,
    );
    application["meta-data"].push({ $: { "android:name": KEY, "android:value": hash } });
    return modConfig;
  });
}
module.exports = Object.assign(withNativeFingerprint, { KEY });
