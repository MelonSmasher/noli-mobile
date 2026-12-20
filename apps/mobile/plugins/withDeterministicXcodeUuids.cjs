// @ts-check
const crypto = require("node:crypto");
const path = require("node:path");

// The `xcode` copy Expo's config plugins load (one module instance, so the patch reaches them);
// the app doesn't depend on it directly.
const configPlugins = path.dirname(
  require.resolve("@expo/config-plugins/package.json", {
    paths: [path.dirname(require.resolve("expo/package.json"))],
  }),
);
const xcode = require(require.resolve("xcode", { paths: [configPlugins] }));

const SEQUENCE = Symbol.for("noli.xcodeUuidSequence");

/**
 * Two clean prebuilds write the same project.pbxproj: new object ids come from sha256 over a
 * per-project counter, not uuid.v4(). Patched on the prototype, as Expo's own mods share it.
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
module.exports = function withDeterministicXcodeUuids(config) {
  const prototype = xcode.project.prototype;
  if (!Reflect.get(prototype, SEQUENCE)) {
    Reflect.set(prototype, SEQUENCE, true);
    /** @type {WeakMap<object, number>} */
    const counters = new WeakMap();
    /** @this {{ allUuids(): string[] }} */
    prototype.generateUuid = function generateDeterministicUuid() {
      const existing = new Set(this.allUuids());
      for (;;) {
        const counter = (counters.get(this) ?? 0) + 1;
        counters.set(this, counter);
        const id = crypto
          .createHash("sha256")
          .update(`noli-mobile:pbxproj:${counter}`)
          .digest("hex")
          .slice(0, 24)
          .toUpperCase();
        if (!existing.has(id)) return id;
      }
    };
  }
  return config;
};
