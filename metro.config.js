// @ts-check
const { getDefaultConfig } = require("expo/metro-config");

const { resolverFor } = require("./scripts/lib/metro-variant.cjs");

const config = getDefaultConfig(__dirname);

// jsonc-parser's ES module build, and production's stand-ins for
// development-only modules (scripts/lib/metro-variant.cjs).
config.resolver.resolveRequest = resolverFor(process.env.APP_VARIANT);

module.exports = config;
