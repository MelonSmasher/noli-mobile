// @ts-check
const { withDangerousMod, withSettingsGradle } = require("expo/config-plugins");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

/**
 * modules/noli-frame-meter is a perf instrument for development and preview
 * builds. Production builds leave it out of Expo autolinking
 * on both platforms, so none of its native code is compiled into them and
 * `frameMeter()` returns null there.
 */
const MODULE = "noli-frame-meter";

const PODFILE_CALL = /^(\s*)use_expo_modules!\s*(?:\((.*)\))?\s*$/m;
const GRADLE_CALL = /^(\s*)expoAutolinking\.useExpoModules\(\)/m;

/**
 * The Podfile with `use_expo_modules!` excluding the frame meter.
 * @param {string} podfile
 */
function excludeFromPodfile(podfile) {
  const match = PODFILE_CALL.exec(podfile);
  if (!match) throw new Error("withFrameMeterGate: use_expo_modules! not found in the Podfile");
  if (match[2]) throw new Error("withFrameMeterGate: use_expo_modules! already has options");
  return podfile.replace(PODFILE_CALL, `$1use_expo_modules!(exclude: ['${MODULE}'])`);
}

/**
 * settings.gradle with Expo autolinking excluding the frame meter.
 * @param {string} settings
 */
function excludeFromSettings(settings) {
  if (!GRADLE_CALL.test(settings))
    throw new Error(
      "withFrameMeterGate: expoAutolinking.useExpoModules() not found in settings.gradle",
    );
  return settings.replace(
    GRADLE_CALL,
    `$1expoAutolinking.exclude = ["${MODULE}"]\n$1expoAutolinking.useExpoModules()`,
  );
}

/** @type {import("expo/config-plugins").ConfigPlugin<{ variant: string }>} */
function withFrameMeterGate(config, { variant }) {
  if (variant !== "production") return config;
  config = withDangerousMod(config, [
    "ios",
    (mod) => {
      const podfile = path.join(mod.modRequest.platformProjectRoot, "Podfile");
      writeFileSync(podfile, excludeFromPodfile(readFileSync(podfile, "utf8")));
      return mod;
    },
  ]);
  return withSettingsGradle(config, (mod) => {
    mod.modResults.contents = excludeFromSettings(mod.modResults.contents);
    return mod;
  });
}

module.exports = withFrameMeterGate;
module.exports.MODULE = MODULE;
module.exports.excludeFromPodfile = excludeFromPodfile;
module.exports.excludeFromSettings = excludeFromSettings;
