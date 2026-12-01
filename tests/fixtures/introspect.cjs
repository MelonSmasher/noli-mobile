// @ts-check
// Runs `expo config --type introspect` the way the Expo CLI does
// (@expo/cli config/configAsync.js: getPrebuildConfigAsync, then
// compileModsAsync with `introspect: true`) and prints the resolved config as
// JSON, with opt-in faults for tests/expo-introspect.test.ts's negative
// controls. Nothing in the project is modified:
//
//   --restore-fingerprint-write   withNativeFingerprint without its
//       introspection guard: the real plugin's source with its `introspect` guard
//       removed, loaded in this process only. Its mods run against a temporary
//       mirror of the project without ios/ and android/, so the write it now
//       attempts can never land in the checkout.
//   --drop-non-exempt-encryption  app.config.ts's `ITSAppUsesNonExemptEncryption`
//       removed from the resolved config before the mods run, as if it had
//       lost the declaration.
//   --photos-permission-off  expo-image-picker's config plugin run with
//       `photosPermission: false`, as app.config.ts had it when build 0.1.1
//       (101) failed App Store processing.
//
// Usage: APP_VARIANT=<variant> node tests/fixtures/introspect.cjs [flags]
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

// Real paths: Expo resolves plugins through them (macOS /tmp is /private/tmp),
// and the injected plugin has to sit under the same cache key.
const projectRoot = fs.realpathSync(path.join(__dirname, "..", ".."));
const projectRequire = Module.createRequire(path.join(projectRoot, "package.json"));
const flags = new Set(process.argv.slice(2));
const FLAGS = [
  "--restore-fingerprint-write",
  "--drop-non-exempt-encryption",
  "--photos-permission-off",
];
for (const flag of flags) {
  if (!FLAGS.includes(flag)) throw new Error(`Unknown flag ${flag}; expected ${FLAGS.join(", ")}.`);
}

/** Loads withNativeFingerprint with its write unconditional, in place of the real one. */
function restoreFingerprintWrite() {
  const pluginPath = path.join(projectRoot, "plugins", "withNativeFingerprint.cjs");
  const source = fs.readFileSync(pluginPath, "utf8");
  const guard = "  if (!introspect) {\n";
  if (source.split(guard).length !== 2) {
    throw new Error(`Expected exactly one \`${guard.trim()}\` in ${pluginPath}.`);
  }
  const plugin = new Module(pluginPath);
  plugin.filename = pluginPath;
  // @ts-expect-error: Node's internal lookup paths, as Module.prototype.load sets them.
  plugin.paths = Module._nodeModulePaths(path.dirname(pluginPath));
  // @ts-expect-error: Module.prototype._compile is internal but stable.
  plugin._compile(source.replace(guard, "  {\n"), pluginPath);
  plugin.loaded = true;
  require.cache[pluginPath] = plugin;
}

/** Puts expo-image-picker's config plugin, with photosPermission forced off, in place of the real one. */
function forcePhotosPermissionOff() {
  const pluginPath = fs.realpathSync(projectRequire.resolve("expo-image-picker/app.plugin.js"));
  const real = projectRequire(pluginPath);
  const withImagePicker = real.default ?? real;
  const cached = require.cache[pluginPath];
  if (!cached) throw new Error(`Expected ${pluginPath} in the require cache.`);
  cached.exports = (/** @type {unknown} */ config, /** @type {object} */ props) =>
    withImagePicker(config, { ...props, photosPermission: false });
}

/** A temporary project root linking every top-level entry except the native directories. */
function mirrorWithoutNativeDirectories() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "noli-introspect-"));
  for (const entry of fs.readdirSync(projectRoot)) {
    if (entry === "ios" || entry === "android" || entry === ".git") continue;
    fs.symlinkSync(path.join(projectRoot, entry), path.join(root, entry));
  }
  return root;
}

async function main() {
  // As `expo config --json`: plugin logging must not reach the JSON on stdout.
  console.log = console.info = console.warn = () => undefined;
  if (flags.has("--restore-fingerprint-write")) restoreFingerprintWrite();
  if (flags.has("--photos-permission-off")) forcePhotosPermissionOff();
  const { getPrebuildConfigAsync } = projectRequire("@expo/prebuild-config");
  const { compileModsAsync } = projectRequire("@expo/config-plugins/build/plugins/mod-compiler.js");
  const platforms = ["ios", "android"];
  const config = await getPrebuildConfigAsync(projectRoot, { platforms });
  if (flags.has("--drop-non-exempt-encryption")) {
    const { ITSAppUsesNonExemptEncryption: _dropped, ...infoPlist } =
      config.exp.ios?.infoPlist ?? {};
    config.exp.ios = { ...config.exp.ios, infoPlist };
  }
  const modRoot = flags.has("--restore-fingerprint-write")
    ? mirrorWithoutNativeDirectories()
    : projectRoot;
  try {
    await compileModsAsync(config.exp, {
      projectRoot: modRoot,
      introspect: true,
      platforms,
      assertMissingModProviders: false,
    });
  } finally {
    if (modRoot !== projectRoot) fs.rmSync(modRoot, { recursive: true, force: true });
  }
  process.stdout.write(JSON.stringify(config.exp));
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : error}\n`);
  process.exitCode = 1;
});
