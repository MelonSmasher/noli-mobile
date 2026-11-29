// @ts-check
const crypto = require("node:crypto");

// @ts-expect-error -- `xcode` ships no type declarations.
const xcode = require("xcode");

const SEQUENCE = Symbol.for("noli.xcodeUuidSequence");

/**
 * Makes object identifiers added to project.pbxproj deterministic so two clean
 * prebuilds produce identical trees (the reproducibility check).
 *
 * The `xcode` package draws identifiers from uuid.v4(), so every prebuild
 * renamed objects added by plugins such as expo-font. Identifiers here are the
 * first 24 hex digits of sha256 over a per-project counter: same plugins and
 * inputs, same identifiers. Collisions are skipped exactly as upstream does.
 * The patch has to be on the prototype: Expo's own mods may run before any
 * plugin mod and they all share this module instance.
 *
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
