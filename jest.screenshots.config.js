// @ts-check
const base = require("./jest.config.js");

// Baselines show local times (Tasks rows); the workers inherit this zone, so a
// render on a laptop matches CI's (UTC). A test file can't set it: Jest gives
// each file its own copy of process.env.
process.env.TZ = "UTC";

/**
 * Render ("screenshot") tests: every primitive and route in Evergruv light and
 * dark, laid out at iPhone 17 Pro size with the iOS preset and at Pixel 6 size
 * with the Android preset. Each platform keeps its own committed snapshots
 * (the baselines); `--ci` fails on any difference or missing baseline.
 *
 * @param {"ios" | "android"} platform
 * @returns {import("jest").Config}
 */
const project = (platform) => ({
  ...base,
  preset: `jest-expo/${platform}`,
  displayName: platform,
  roots: ["<rootDir>/src"],
  testMatch: ["<rootDir>/src/**/*.screenshot.test.tsx"],
  testPathIgnorePatterns: ["/node_modules/"],
});

/** @type {import("jest").Config} */
module.exports = { projects: [project("ios"), project("android")] };
