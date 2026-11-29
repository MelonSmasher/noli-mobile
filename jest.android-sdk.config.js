// @ts-check
/**
 * Tests that drive Android SDK tools (llvm-readelf, zipalign, NDK clang); the
 * Android CI job runs them. They are Node tooling tests, so they get Babel's
 * TypeScript transform without jest-expo's React Native preset. That preset
 * also installs Expo's lazy globals (`fetch`, `structuredClone`, ...), which
 * Jest 30 reads during teardown on the CI image's Node 22, and their getters
 * then `require` after the test file has finished, which Jest refuses.
 *
 * @type {import("jest").Config}
 */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/scripts"],
  testMatch: ["**/*.android-sdk.test.ts"],
  transform: {
    "\\.[jt]sx?$": ["babel-jest", { presets: ["babel-preset-expo"] }],
  },
};
