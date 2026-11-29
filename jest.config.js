// @ts-check
const preset = require("jest-expo/jest-preset");

// The Noli shared packages ship ES modules, as does marked (the
// timeline's Markdown lexer), so Jest transforms them like the React Native
// packages jest-expo already lists.
const [nodeModules, ...transformIgnorePatterns] = preset.transformIgnorePatterns;
if (!nodeModules?.startsWith("/node_modules/(?!(")) {
  throw new Error(`Unexpected jest-expo transformIgnorePatterns: ${String(nodeModules)}`);
}

/** @type {import("jest").Config} */
module.exports = {
  preset: "jest-expo",
  resolver: "<rootDir>/jest.resolver.js",
  // Gesture Handler's own mocks: its native module and UI-runtime bindings do
  // not exist under Jest; likewise the noli-runtime, noli-radio and noli-voice native modules.
  setupFiles: [
    "react-native-gesture-handler/jestSetup.js",
    "<rootDir>/modules/noli-runtime/jest-setup.js",
    "<rootDir>/modules/noli-radio/jest-setup.js",
    "<rootDir>/modules/noli-voice/jest-setup.js",
    "<rootDir>/modules/noli-terminal/jest-setup.js",
    "<rootDir>/jest.setup.js",
  ],
  roots: [
    "<rootDir>/src",
    "<rootDir>/modules",
    "<rootDir>/scripts",
    "<rootDir>/plugins",
    "<rootDir>/tests",
  ],
  transformIgnorePatterns: [
    nodeModules.replace("/node_modules/(?!(", "/node_modules/(?!(@melonsmasher/noli-|marked/|"),
    ...transformIgnorePatterns,
  ],
  // Tests that drive Android SDK tools (llvm-readelf, zipalign, NDK clang) run
  // in the Android CI job via jest.android-sdk.config.js.
  // Render tests run per platform through jest.screenshots.config.js.
  testPathIgnorePatterns: [
    "/node_modules/",
    "\\.android-sdk\\.test\\.ts$",
    "\\.screenshot\\.test\\.tsx$",
  ],
};
