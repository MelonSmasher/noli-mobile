// @ts-check
const reanimatedResolver = require("react-native-reanimated/jest/resolver");

/**
 * Reanimated's resolver gives Reanimated and Worklets their web implementations
 * under Jest, which has no native worklet runtime. Gesture Handler 3 then asks
 * those web Worklets for the UI runtime holder at import time, which they
 * refuse; its own web variant of that binding is the matching no-op.
 *
 * @type {import("jest-resolve").SyncResolver}
 */
module.exports = (request, options) => {
  if (
    options.basedir.includes("react-native-gesture-handler") &&
    request.endsWith("/installUIRuntimeBindings")
  ) {
    return options.defaultResolver(`${request}.web`, options);
  }
  return reanimatedResolver(request, options);
};
