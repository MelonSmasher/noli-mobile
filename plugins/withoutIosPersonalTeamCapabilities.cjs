// @ts-check
const { withEntitlementsPlist } = require("expo/config-plugins");

/**
 * Entitlements an Xcode Personal Team (free Apple ID) cannot provision, applied
 * only for NOLI_IOS_TEAM_KIND=personal; paid-team builds keep them.
 * Apple's membership table lists push notifications,
 * associated domains and Sign in with Apple as paid-only. App Groups are
 * listed as available to free accounts while T3 reports they fail to sign;
 * they are stripped too until a signed Personal Team build proves otherwise.
 * app.config.ts registers this plugin first so it runs after every other
 * entitlements mod.
 */
const PAID_ONLY_ENTITLEMENTS = [
  "aps-environment",
  "com.apple.developer.associated-domains",
  "com.apple.developer.applesignin",
  "com.apple.security.application-groups",
];

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withoutIosPersonalTeamCapabilities(config) {
  return withEntitlementsPlist(config, (modConfig) => {
    for (const key of PAID_ONLY_ENTITLEMENTS) delete modConfig.modResults[key];
    return modConfig;
  });
}
module.exports = Object.assign(withoutIosPersonalTeamCapabilities, { PAID_ONLY_ENTITLEMENTS });
