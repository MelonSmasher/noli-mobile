// @ts-check
const { SourceSkips } = require("expo/fingerprint");

/**
 * Native-compatibility inputs for scripts/native-client.ts and the
 * NOLI_NATIVE_FINGERPRINT value embedded by plugins/withNativeFingerprint.cjs.
 *
 * - `files` for config plugins and native modules: the hash covers file
 *   contents, so editing a local plugin or module marks dev clients stale.
 * - `extra` is skipped because app.config.ts reads the generated fingerprint
 *   into it; it carries JS-only values.
 * - The app version is skipped: a version bump alone does not change what the
 *   dev client can load.
 * - noli-runtime's fetched native packages (`vendor/`) are covered by
 *   `mesh-core.lock.json`, which pins every byte; whether and when they were
 *   fetched must not change the hash. Its Gradle and CMake outputs are build
 *   products.
 *
 * @type {import("expo/fingerprint").Config}
 */
module.exports = {
  sourceSkips:
    SourceSkips.PackageJsonAndroidAndIosScriptsIfNotContainRun |
    SourceSkips.ExpoConfigVersions |
    SourceSkips.ExpoConfigRuntimeVersionIfString |
    SourceSkips.EasJson |
    SourceSkips.Easignore |
    SourceSkips.ExpoConfigExtraSection,
  ignorePaths: [
    "modules/noli-runtime/vendor/**/*",
    "modules/noli-runtime/android/build/**/*",
    "modules/noli-runtime/android/.cxx/**/*",
    "modules/noli-vault/android/build/**/*",
    "modules/noli-vault/android/.cxx/**/*",
  ],
  nativeModuleSourceType: "files",
  configPluginSourceType: "files",
};
