// @ts-check
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

/** expo-sharing's extension target and the principal class its Info.plist names. */
const TARGET = "expo-sharing-extension";
const CONTROLLER = "ShareIntoViewController.swift";
const SOURCE = path.join(__dirname, "share-extension", CONTROLLER);

/**
 * Noli's share extension controller in place of
 * expo-sharing's template, which keeps every share under one UserDefaults key
 * (a second share before Noli opens replaces the first) and resolves nothing
 * Noli needs. expo-sharing still creates the target, its Info.plist
 * (activation rule, AppGroupId, MainTargetUrlScheme) and entitlements.
 *
 * app.config.ts registers this before expo-sharing: Expo runs dangerous mods
 * in reverse registration order, so this copy lands after expo-sharing has
 * written its template.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withNoliShareExtension(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const directory = path.join(modConfig.modRequest.platformProjectRoot, TARGET);
      const target = path.join(directory, CONTROLLER);
      if (!fs.existsSync(target)) {
        throw new Error(
          `withNoliShareExtension: ${target} is missing; expo-sharing's ios extension must run first (register this plugin before it).`,
        );
      }
      fs.copyFileSync(SOURCE, target);
      return modConfig;
    },
  ]);
}

module.exports = Object.assign(withNoliShareExtension, { TARGET, SOURCE });
