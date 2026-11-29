// @ts-check
const { withAppBuildGradle } = require("expo/config-plugins");

const DEBUG_SIGNED_RELEASE = `            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug`;

const SIGNING_CONFIGS = "    signingConfigs {\n";

const RELEASE_SIGNING_CONFIG = `    signingConfigs {
        release {
            // Self-signed project key (README: Android release keystore). Read from
            // the environment so the key never enters the generated project.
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
// A release APK must never fall back to the debug key: a later build signed
// with the real key could not update it without uninstalling, which deletes
// the mesh identity and drafts.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        def missing = ["NOLI_ANDROID_KEYSTORE", "NOLI_ANDROID_KEYSTORE_PASSWORD", "NOLI_ANDROID_KEY_ALIAS", "NOLI_ANDROID_KEY_PASSWORD"]
            .findAll { !System.getenv(it) }
        if (!missing.isEmpty()) {
            throw new GradleException("Release builds need the project keystore; set " + missing.join(", ") + " (README: Android release keystore).")
        }
    }
}
`;

/**
 * Signs release builds (preview, production) with the project keystore named
 * by NOLI_ANDROID_KEYSTORE* instead of the template's debug key, and fails the
 * release build when the keystore is not configured.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    let gradle = modConfig.modResults.contents;
    if (!gradle.includes(DEBUG_SIGNED_RELEASE) || !gradle.includes(SIGNING_CONFIGS)) {
      throw new Error(
        "withAndroidReleaseSigning: android/app/build.gradle no longer matches the Expo template; update the plugin.",
      );
    }
    gradle = gradle.replace(SIGNING_CONFIGS, RELEASE_SIGNING_CONFIG);
    gradle = gradle.replace(
      DEBUG_SIGNED_RELEASE,
      "            signingConfig signingConfigs.release",
    );
    modConfig.modResults.contents = `${gradle}${RELEASE_GUARD}`;
    return modConfig;
  });
}

module.exports = withAndroidReleaseSigning;
