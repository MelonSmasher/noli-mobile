// @ts-check
const fs = require("node:fs");
const path = require("node:path");

const { withDangerousMod } = require("expo/config-plugins");

/** Must match NATIVE_VARIANT_FILE in app.config.ts. */
const FILE = "noli-native-variant.json";

/**
 * Records the variant (APP_VARIANT) a native project was generated for, next
 * to it. The embedded app config is evaluated again during the native build
 * (expo-constants' build phase on iOS, its Gradle task on Android), where
 * APP_VARIANT may not be set; app.config.ts reads this record into
 * `extra.nativeVariant`, so Settings -> About reports the variant the binary
 * was built as. Prebuild only: introspection writes nothing.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNativeVariant(config) {
  const variant = config.extra?.appVariant;
  if (typeof variant !== "string") {
    throw new Error("withNativeVariant: extra.appVariant must be set before this plugin runs.");
  }
  for (const platform of /** @type {const} */ (["ios", "android"])) {
    config = withDangerousMod(config, [
      platform,
      async (modConfig) => {
        const { platformProjectRoot, introspect } = modConfig.modRequest;
        if (!introspect) {
          fs.writeFileSync(
            path.join(platformProjectRoot, FILE),
            `${JSON.stringify({ platform, variant })}\n`,
          );
        }
        return modConfig;
      },
    ]);
  }
  return config;
}
module.exports = Object.assign(withNativeVariant, { FILE });
