const { withSettingsGradle } = require("expo/config-plugins");

// A pluginManagement block with no repositories falls back to Gradle's plugin portal alone, which
// then serves the settings plugins' own dependencies (kotlin-stdlib, guava, gson) as a Maven
// proxy; its outages failed whole Android builds. Google and Maven Central hold all of them. Of the
// plugins libraries apply by id, only Spotless (formatting) has its marker on the portal alone; its
// plugin itself is on Maven Central, so the id is resolved to that.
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
