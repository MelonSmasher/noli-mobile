// @ts-check
const { withInfoPlist } = require("expo/config-plugins");

/** The service expo-dev-launcher declares so a development build can find Metro on the network. */
const DEV_LAUNCHER_SERVICE = "_expo._tcp";

/**
 * Removes the dev launcher's Bonjour service, and the key once empty. Expo's Release phase leaves
 * it in: with no input files declared, Xcode can run it before Info.plist exists, and it hides errors.
 * NSLocalNetworkUsageDescription stays: Mesh Core uses the local network for direct paths.
 * @param {Record<string, unknown>} infoPlist
 */
function withoutDevLauncherService(infoPlist) {
  const services = infoPlist.NSBonjourServices;
  if (!Array.isArray(services)) return infoPlist;
  const { NSBonjourServices: _removed, ...rest } = infoPlist;
  // As the dev launcher compares: case aside, and with or without the trailing dot.
  const kept = services.filter(
    (service) =>
      typeof service !== "string" ||
      service.toLowerCase().replace(/\.$/, "") !== DEV_LAUNCHER_SERVICE,
  );
  return kept.length === 0 ? rest : { ...rest, NSBonjourServices: kept };
}

/**
 * Preview and production only: a development build keeps the service, so its dev launcher still
 * finds Metro. Registered before expo-dev-client, whose Info.plist mod then runs first.
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
function withoutDevLauncherBonjour(config) {
  return withInfoPlist(config, (modConfig) => {
    modConfig.modResults = /** @type {typeof modConfig.modResults} */ (
      withoutDevLauncherService(modConfig.modResults)
    );
    return modConfig;
  });
}

module.exports = Object.assign(withoutDevLauncherBonjour, { withoutDevLauncherService });
