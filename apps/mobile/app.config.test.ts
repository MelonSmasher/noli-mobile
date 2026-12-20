import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";
import { EVERGRUV_THEME } from "@noli/shared/themePalettes";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { CHROME_FONT_FAMILIES, INTER_FONT_FAMILIES } from "./src/lib/fontNames";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "codes.noli.mobile"],
  ["production", "codes.noli.mobile"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Nothing is hosted for the phone: no verified links and no associated domains.
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
});

it("numbers store builds from the version, within what both stores accept", async () => {
  const { storeBuildNumber } = await import("./app.config.ts");
  expect(storeBuildNumber("0.2.0")).toBe(200);
  expect(storeBuildNumber("1.12.3")).toBe(11203);
  expect(() => storeBuildNumber("0.0.0")).toThrow("outside the stores");
  expect(() => storeBuildNumber("210001.0.0")).toThrow("outside the stores");
  expect(() => storeBuildNumber("0.100.0")).toThrow("major.minor.patch");
});

it("paints the splash on Evergruv's canvas in light and dark", async () => {
  const config = await loadConfig(undefined);
  const splash = config.plugins?.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "expo-splash-screen",
  ) as [string, { backgroundColor: string; dark: { backgroundColor: string } }] | undefined;
  expect(splash?.[1].backgroundColor).toBe(EVERGRUV_THEME.colors.canvas);
  expect(splash?.[1].dark.backgroundColor).toBe(EVERGRUV_THEME.variants?.dark?.canvas);
});

/** The PostScript name (name ID 6) of a TrueType font, the name iOS resolves a family by. */
function postScriptName(path: string): string {
  const data = NodeFS.readFileSync(path);
  const tables = data.readUInt16BE(4);
  for (let index = 0; index < tables; index++) {
    const record = 12 + 16 * index;
    if (data.toString("latin1", record, record + 4) !== "name") continue;
    const table = data.readUInt32BE(record + 8);
    const count = data.readUInt16BE(table + 2);
    const strings = table + data.readUInt16BE(table + 4);
    for (let entry = 0; entry < count; entry++) {
      const at = table + 6 + 12 * entry;
      if (data.readUInt16BE(at) !== 3 || data.readUInt16BE(at + 6) !== 6) continue;
      const start = strings + data.readUInt16BE(at + 10);
      const bytes = data.subarray(start, start + data.readUInt16BE(at + 8));
      return bytes.swap16().toString("utf16le");
    }
  }
  throw new Error(`no PostScript name in ${path}`);
}

it("registers every face the app asks for, under the name the face carries", async () => {
  const config = await loadConfig(undefined);
  const plugin = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-font",
  ) as
    | [string, { ios: { fonts: string[] }; android: { fonts: Array<{ fontFamily: string }> } }]
    | undefined;
  const families = [...Object.values(INTER_FONT_FAMILIES), ...Object.values(CHROME_FONT_FAMILIES)];
  const android = plugin![1].android.fonts.map((font) => font.fontFamily);
  const require = NodeModule.createRequire(new URL("./package.json", import.meta.url));
  const ios = plugin![1].ios.fonts.map((path) =>
    postScriptName(
      path.startsWith("./") ? new URL(path, import.meta.url).pathname : require.resolve(path),
    ),
  );
  for (const family of families) {
    expect(android, family).toContain(family);
    expect(ios, family).toContain(family);
  }

  const css = NodeFS.readFileSync(new URL("./global.css", import.meta.url), "utf8");
  expect(css).toContain(`--font-sans: "${INTER_FONT_FAMILIES.regular}";`);
  expect(css).toContain(`--font-medium: "${INTER_FONT_FAMILIES.medium}";`);
  expect(css).toContain(`--noli-font-semibold: "${INTER_FONT_FAMILIES.semibold}";`);
  expect(css).toContain(`--font-bold: "${INTER_FONT_FAMILIES.bold}";`);
  expect(css).toContain(`--font-chrome: "${CHROME_FONT_FAMILIES.regular}";`);
  expect(css).toContain(`--noli-font-chrome-medium: "${CHROME_FONT_FAMILIES.medium}";`);
  expect(css).toContain(`--noli-font-chrome-bold: "${CHROME_FONT_FAMILIES.bold}";`);
});

it("names Android font resources in the native styles as expo-font registers them", () => {
  const require = NodeModule.createRequire(new URL("./package.json", import.meta.url));
  // expo-font's own naming; its package exports do not list the plugin's helpers.
  const utils = new URL(
    "plugin/build/utils.js",
    NodeURL.pathToFileURL(require.resolve("expo-font/package.json")),
  );
  const { toValidAndroidResourceName } = require(NodeURL.fileURLToPath(utils)) as {
    toValidAndroidResourceName: (value: string) => string;
  };
  const registered = new Set(
    [...Object.values(INTER_FONT_FAMILIES), ...Object.values(CHROME_FONT_FAMILIES)].map(
      (family) => `xml_${toValidAndroidResourceName(family)}`,
    ),
  );
  for (const plugin of ["withAndroidModernAlertDialog.cjs", "withAndroidModernPopupMenu.cjs"]) {
    const source = NodeFS.readFileSync(new URL(`./plugins/${plugin}`, import.meta.url), "utf8");
    const used = [...source.matchAll(/@font\/([a-z0-9_]+)/g)].map((match) => match[1]);
    expect(used.length, plugin).toBeGreaterThan(0);
    for (const name of used) expect(registered, `${plugin}: ${name}`).toContain(name);
  }
});

/** One file of a gzipped tarball, such as Expo's prebuild template. */
function fileInTarball(tarball: Uint8Array, name: string): string {
  const tar = NodeZlib.gunzipSync(tarball);
  const text = (start: number, length: number) =>
    tar
      .subarray(start, start + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  for (let offset = 0; offset + 512 <= tar.length;) {
    const path = [text(offset + 345, 155), text(offset, 100)].filter(Boolean).join("/");
    if (path === "") break;
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8);
    if (path.endsWith(name)) return text(offset + 512, size);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} is not in the tarball`);
}

it("signs Android release builds with the project keystore, never the debug key", async () => {
  const config = await loadConfig(undefined);
  expect(config.plugins).toContain("./plugins/withAndroidReleaseSigning.cjs");
  const require = NodeModule.createRequire(new URL("./package.json", import.meta.url));
  const { withReleaseSigning } = require("./plugins/withAndroidReleaseSigning.cjs") as {
    withReleaseSigning: (gradle: string) => string;
  };
  // The template prebuild starts from, so an Expo upgrade that changes it fails here first.
  const template = fileInTarball(
    NodeFS.readFileSync(require.resolve("expo/template.tgz")),
    "android/app/build.gradle",
  );
  const signed = withReleaseSigning(template);
  const release = signed.slice(signed.indexOf("buildTypes {"));
  expect(release).toMatch(/release \{\n\s+signingConfig signingConfigs\.release/);
  expect(signed).toContain('System.getenv("NOLI_ANDROID_KEYSTORE")');
  expect(signed).toContain('tasks.matching { it.name == "preReleaseBuild" }');
  expect(withReleaseSigning(signed)).toBe(signed);
  expect(() => withReleaseSigning(template.replace("signingConfigs {", "signing {"))).toThrow(
    "no longer matches the Expo template",
  );
});

it("resolves Gradle's settings plugins from Google and Maven Central, never the plugin portal", async () => {
  const config = await loadConfig(undefined);
  expect(config.plugins).toContain("./plugins/withGradlePluginRepositories.cjs");
  const require = NodeModule.createRequire(new URL("./package.json", import.meta.url));
  const { withPluginRepositories } = require("./plugins/withGradlePluginRepositories.cjs") as {
    withPluginRepositories: (settings: string) => string;
  };
  const template = fileInTarball(
    NodeFS.readFileSync(require.resolve("expo/template.tgz")),
    "android/settings.gradle",
  );
  const settings = withPluginRepositories(template);
  expect(settings).toMatch(
    /^pluginManagement \{\n {2}repositories \{\n {4}google\(\)\n {4}mavenCentral\(\)\n {2}\}\n/,
  );
  expect(settings).not.toContain("gradlePluginPortal");
  expect(settings).toContain(
    'useModule("com.diffplug.spotless:spotless-plugin-gradle:${requested.version}")',
  );
  expect(withPluginRepositories(settings)).toBe(settings);
  expect(() => withPluginRepositories(`// header\n${template}`)).toThrow(
    "no longer matches the Expo template",
  );
  // Repositories declared elsewhere in the file are not the plugin block's.
  const later = `${template}\ndependencyResolutionManagement {\n  repositories {\n  }\n}\n`;
  expect(withPluginRepositories(later).endsWith("repositories {\n  }\n}\n")).toBe(true);
});

it("blocks the Android permissions only libraries ask for", async () => {
  const config = await loadConfig(undefined);
  expect(config.android?.blockedPermissions).toEqual([
    "android.permission.ACTIVITY_RECOGNITION",
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
    "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
  ]);
});

it("drops the dev launcher's Bonjour service from store builds only", async () => {
  const plugin = "./plugins/withoutDevLauncherBonjour.cjs";
  expect((await loadConfig(undefined)).plugins?.[0]).toBe(plugin);
  expect((await loadConfig("production")).plugins).toContain(plugin);
  expect((await loadConfig("preview")).plugins).toContain(plugin);
  expect((await loadConfig("development")).plugins).not.toContain(plugin);
  const require = NodeModule.createRequire(new URL("./package.json", import.meta.url));
  const { withoutDevLauncherService } = require(plugin) as {
    withoutDevLauncherService: (plist: Record<string, unknown>) => Record<string, unknown>;
  };
  const description = { NSLocalNetworkUsageDescription: "Noli connects directly" };
  expect(withoutDevLauncherService({ ...description, NSBonjourServices: ["_expo._tcp"] })).toEqual(
    description,
  );
  expect(
    withoutDevLauncherService({ ...description, NSBonjourServices: ["_expo._tcp", "_other._tcp"] }),
  ).toEqual({ ...description, NSBonjourServices: ["_other._tcp"] });
  expect(withoutDevLauncherService(description)).toEqual(description);
  expect(withoutDevLauncherService({ NSBonjourServices: ["_Expo._tcp."] })).toEqual({});
  // The Info.plist prebuild writes, after every plugin's mods, as Expo's CLI resolves it.
  const resolvedServices = (variant: string) => {
    const output = NodeChildProcess.execFileSync(
      process.execPath,
      [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
      {
        cwd: NodeURL.fileURLToPath(new URL(".", import.meta.url)),
        env: { ...process.env, APP_VARIANT: variant },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return (JSON.parse(output) as { ios: { infoPlist: Record<string, unknown> } }).ios.infoPlist
      .NSBonjourServices;
  };
  expect(resolvedServices("production")).toBeUndefined();
  expect(resolvedServices("development")).toEqual(["_expo._tcp"]);
});
