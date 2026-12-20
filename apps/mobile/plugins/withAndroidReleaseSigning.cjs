// @ts-check
const { withAppBuildGradle } = require("expo/config-plugins");

const DEBUG_SIGNED_RELEASE = `            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug`;

const SIGNING_CONFIGS = "    signingConfigs {\n";

const RELEASE_SIGNING_CONFIG = `    signingConfigs {
        release {
            // The project key, or a throwaway one (.github/scripts/throwaway-keystore.sh), read from
            // the environment so no key enters the generated project.
            def noliKeystore = System.getenv("NOLI_ANDROID_KEYSTORE")
            if (noliKeystore) {
                storeFile file(noliKeystore)
                storePassword System.getenv("NOLI_ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("NOLI_ANDROID_KEY_ALIAS")
                keyPassword System.getenv("NOLI_ANDROID_KEY_PASSWORD")
            }
        }
`;

const RELEASE_GUARD = `
// A release build never falls back to the debug key: a later build signed with the project key
// could not update it without an uninstall, which deletes the Mesh identity and unsent work.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        def missing = ["NOLI_ANDROID_KEYSTORE", "NOLI_ANDROID_KEYSTORE_PASSWORD", "NOLI_ANDROID_KEY_ALIAS", "NOLI_ANDROID_KEY_PASSWORD"]
            .findAll { !System.getenv(it) }
        if (!missing.isEmpty()) {
            throw new GradleException("Release builds need a keystore; set " + missing.join(", ") + ". For a build that is only checked or run on an emulator, run eval \\"\\$(.github/scripts/throwaway-keystore.sh)\\" from the repository root first.")
        }
    }
}
`;

/**
 * Signs release builds with the keystore NOLI_ANDROID_KEYSTORE* names instead of the template's
 * debug key, and fails a release build when none is set.
 *
 * @param {string} gradle The generated android/app/build.gradle.
 * @returns {string}
 */
function withReleaseSigning(gradle) {
  // A prebuild without --clean runs this over a project it already changed.
  if (gradle.endsWith(RELEASE_GUARD)) return gradle;
  if (!gradle.includes(DEBUG_SIGNED_RELEASE) || !gradle.includes(SIGNING_CONFIGS)) {
    throw new Error(
      "withAndroidReleaseSigning: android/app/build.gradle no longer matches the Expo template; update the plugin.",
    );
  }
  return `${gradle
    .replace(SIGNING_CONFIGS, RELEASE_SIGNING_CONFIG)
    .replace(
      DEBUG_SIGNED_RELEASE,
      "            signingConfig signingConfigs.release",
    )}${RELEASE_GUARD}`;
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    modConfig.modResults.contents = withReleaseSigning(modConfig.modResults.contents);
    return modConfig;
  });
}

module.exports = Object.assign(withAndroidReleaseSigning, { withReleaseSigning });
