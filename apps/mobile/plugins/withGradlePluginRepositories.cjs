const { withSettingsGradle } = require("expo/config-plugins");

// Without repositories, pluginManagement falls back to the plugin portal alone, which then serves
// the settings plugins' dependencies too; its outages failed whole builds. Google and Maven Central
// hold them all. Spotless's id has its marker only on the portal, so it maps to its Central module.
const OPENING = "pluginManagement {\n";
const REPOSITORIES = `  repositories {
    google()
    mavenCentral()
  }
  resolutionStrategy {
    eachPlugin {
      if (requested.id.id == "com.diffplug.spotless") {
        useModule("com.diffplug.spotless:spotless-plugin-gradle:\${requested.version}")
      }
    }
  }
`;

/**
 * Gives the generated settings.gradle's pluginManagement Google and Maven Central, and Spotless's
 * plugin by its module, so nothing resolves from the plugin portal.
 *
 * @param {string} settings The generated android/settings.gradle.
 * @returns {string}
 */
function withPluginRepositories(settings) {
  // A prebuild without --clean runs this over a project it already changed.
  if (settings.includes(`${OPENING}${REPOSITORIES}`)) return settings;
  if (
    !settings.startsWith(OPENING) ||
    /pluginManagement\s*\{[^]*?(?:repositories|resolutionStrategy)\s*\{/.test(settings)
  ) {
    throw new Error(
      "withGradlePluginRepositories: android/settings.gradle no longer matches the Expo template; update the plugin.",
    );
  }
  return `${OPENING}${REPOSITORIES}${settings.slice(OPENING.length)}`;
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withGradlePluginRepositories(config) {
  return withSettingsGradle(config, (modConfig) => {
    modConfig.modResults.contents = withPluginRepositories(modConfig.modResults.contents);
    return modConfig;
  });
}

module.exports = Object.assign(withGradlePluginRepositories, { withPluginRepositories });
