import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { BRAND_SPLASH_LIGHT, BRAND_TILE, VARIANTS, type AppVariant } from "../../app.config";
import { ZipFile } from "./check-16k";
import { androidHome, runChecked, type Env } from "./process";

/**
 * Checks that the app icons and splash generated from assets/brand
 * reached the built APKs and .app: prebuild output alone
 * does not prove the build kept them.
 */

const VARIANT_NAMES = Object.keys(VARIANTS) as AppVariant[];

// ---------------------------------------------------------------------------
// aapt2 dump resources parsing

/** One configuration of a resource: `(night-v8) (file) res/x.png type=PNG` or `() #ff1d2021`. */
export interface ResourceValue {
  /** The qualifier list without parentheses; "" for the default configuration. */
  readonly config: string;
  readonly value: string;
}

/** `aapt2 dump resources`, indexed by name and by resource ID. */
export interface ResourceTable {
  /** `type/name` → its configurations. */
  readonly byName: ReadonlyMap<string, readonly ResourceValue[]>;
  /** Resource ID (e.g. 0x7f0f0001) → `type/name`. */
  readonly nameById: ReadonlyMap<number, string>;
}

const RESOURCE_LINE = /^\s+resource 0x([0-9a-f]+) ([\w.-]+\/[\w.-]+)\s*$/i;
const VALUE_LINE = /^\s+\(([^)]*)\) (.*)$/;

export function parseResources(dump: string): ResourceTable {
  const byName = new Map<string, ResourceValue[]>();
  const nameById = new Map<number, string>();
  let current: ResourceValue[] | null = null;
  for (const line of dump.split("\n")) {
    const resource = RESOURCE_LINE.exec(line);
    if (resource) {
      const name = resource[2] ?? "";
      current = [];
      byName.set(name, current);
      nameById.set(Number.parseInt(resource[1] ?? "", 16), name);
      continue;
    }
    const value = VALUE_LINE.exec(line);
    if (value && current) current.push({ config: value[1] ?? "", value: (value[2] ?? "").trim() });
    else if (!/^\s{6,}/.test(line)) current = null;
  }
  return { byName, nameById };
}

/** The file path of a `(file) res/…` value, or null for inline values. */
export function resourceFile(value: ResourceValue): string | null {
  return /^\(file\) (\S+)/.exec(value.value)?.[1] ?? null;
}

function qualifiers(config: string): string[] {
  return config === "" ? [] : config.split("-");
}

const DRAWABLE_ATTRIBUTE =
  /^\s*A: http:\/\/schemas\.android\.com\/apk\/res\/android:drawable\(0x01010199\)=@0x([0-9a-f]+)/i;

/**
 * The layers of an `aapt2 dump xmltree` adaptive icon: each child element of
 * <adaptive-icon> and the resource ID its android:drawable references (null
 * when it has none, e.g. an inline drawable).
 */
export function adaptiveLayers(xmltree: string): Map<string, number | null> | null {
  const layers = new Map<string, number | null>();
  let root = false;
  // Indentation of <adaptive-icon>'s children: the first element after the root.
  let childIndent: number | null = null;
  let layer: string | null = null;
  for (const line of xmltree.split("\n")) {
    const element = /^(\s*)E: ([\w:.-]+)/.exec(line);
    if (element) {
      const name = element[2] ?? "";
      const indent = (element[1] ?? "").length;
      if (!root) {
        if (name !== "adaptive-icon") return null;
        root = true;
      } else if (childIndent === null || indent === childIndent) {
        childIndent = indent;
        layer = name;
        layers.set(layer, null);
      }
      continue;
    }
    const drawable = DRAWABLE_ATTRIBUTE.exec(line);
    if (drawable && layer !== null && layers.get(layer) === null) {
      layers.set(layer, Number.parseInt(drawable[1] ?? "", 16));
    }
  }
  return root ? layers : null;
}

// ---------------------------------------------------------------------------
// Android decision logic

export interface AndroidApkInput {
  readonly apk: string;
  readonly variant: AppVariant;
  readonly packageName: string;
  readonly resources: ResourceTable;
  /** xmltree of every file the adaptive launcher entries point at, by path. */
  readonly xmlTrees: ReadonlyMap<string, string>;
  /** CRC-32 of zip entries, by path. */
  readonly crcs: ReadonlyMap<string, number>;
}

/** Launcher layers that carry the variant ribbon, so must differ between variants. */
export const VARIANT_LAYERS = ["background", "monochrome"] as const;

export interface AndroidApkResult {
  readonly apk: string;
  readonly variant: AppVariant;
  /** CRCs of the highest-density ribbon layers, for the cross-variant check. */
  readonly layerCrcs: Readonly<Partial<Record<(typeof VARIANT_LAYERS)[number], number>>>;
  readonly failures: readonly string[];
}

/** Android `#AARRGGBB` for an opaque `#RRGGBB`. */
export function androidColor(hex: string): string {
  return `#ff${hex.replace(/^#/, "").toLowerCase()}`;
}

const LAUNCHER_LAYERS = ["foreground", "background", "monochrome"] as const;
const DENSITIES = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"] as const;

export function assessApk(input: AndroidApkInput): AndroidApkResult {
  const failures: string[] = [];
  const { resources } = input;
  const expectedPackage = VARIANTS[input.variant].applicationId;
  if (input.packageName !== expectedPackage) {
    failures.push(`package is ${input.packageName}, expected ${expectedPackage}`);
  }

  for (const launcher of ["mipmap/ic_launcher", "mipmap/ic_launcher_round"]) {
    const adaptive = (resources.byName.get(launcher) ?? []).find((value) =>
      qualifiers(value.config).includes("anydpi"),
    );
    const file = adaptive && resourceFile(adaptive);
    if (!file) {
      failures.push(`${launcher} has no adaptive (anydpi) icon`);
      continue;
    }
    const layers = adaptiveLayers(input.xmlTrees.get(file) ?? "");
    if (!layers) {
      failures.push(`${launcher} (${file}) is not an <adaptive-icon>`);
      continue;
    }
    for (const layer of LAUNCHER_LAYERS) {
      if (!layers.has(layer)) {
        failures.push(`${launcher} has no <${layer}> layer`);
        continue;
      }
      // Each layer must reference its own generated image, not another layer's.
      const id = layers.get(layer);
      const expected = `mipmap/ic_launcher_${layer}`;
      const target = id == null ? undefined : resources.nameById.get(id);
      if (target !== expected) {
        const actual =
          id == null ? "no android:drawable" : (target ?? `unknown resource 0x${id.toString(16)}`);
        failures.push(`${launcher} <${layer}> references ${actual}, expected ${expected}`);
      }
    }
  }

  const layerCrcs: Partial<Record<(typeof LAUNCHER_LAYERS)[number], number>> = {};
  for (const layer of LAUNCHER_LAYERS) {
    const name = `mipmap/ic_launcher_${layer}`;
    const values = resources.byName.get(name) ?? [];
    for (const density of DENSITIES) {
      const value = values.find((candidate) => qualifiers(candidate.config).includes(density));
      const file = value && resourceFile(value);
      if (!file) {
        failures.push(`${name} has no ${density} image`);
        continue;
      }
      const crc = input.crcs.get(file);
      if (crc === undefined)
        failures.push(`${name} (${density}) points at ${file}, not in the APK`);
      else if (density === "xxxhdpi") layerCrcs[layer] = crc;
    }
  }
  // Three different images: a layer generated from the wrong source shows up here.
  for (const [index, a] of LAUNCHER_LAYERS.entries()) {
    for (const b of LAUNCHER_LAYERS.slice(index + 1)) {
      if (layerCrcs[a] !== undefined && layerCrcs[a] === layerCrcs[b]) {
        failures.push(`the ${a} and ${b} layers are the same image`);
      }
    }
  }

  const logo = resources.byName.get("drawable/splashscreen_logo") ?? [];
  const night = logo.filter((value) => qualifiers(value.config).includes("night"));
  const day = logo.filter((value) => !qualifiers(value.config).includes("night"));
  if (day.length === 0 || day.some((value) => !resourceFile(value))) {
    failures.push("drawable/splashscreen_logo has no light image");
  }
  if (night.length === 0 || night.some((value) => !resourceFile(value))) {
    failures.push("drawable/splashscreen_logo has no dark (night) image");
  }

  const background = resources.byName.get("color/splashscreen_background") ?? [];
  const expectedColors: readonly [string, string][] = [
    ["", androidColor(BRAND_SPLASH_LIGHT)],
    ["night", androidColor(BRAND_TILE)],
  ];
  for (const [config, color] of expectedColors) {
    const actual = background.find((value) => value.config === config)?.value;
    if (actual?.toLowerCase() !== color) {
      failures.push(
        `color/splashscreen_background (${config || "default"}) is ${actual ?? "missing"}, expected ${color}`,
      );
    }
  }
  return { apk: input.apk, variant: input.variant, layerCrcs, failures };
}

/**
 * Every variant's ribbon layers must differ from the others': the background
 * for regular icons and the monochrome layer for Android 13+ themed icons.
 */
export function crossVariantFailures(results: readonly AndroidApkResult[]): string[] {
  const failures: string[] = [];
  for (const [index, a] of results.entries()) {
    for (const b of results.slice(index + 1)) {
      if (a.variant === b.variant) continue;
      for (const layer of VARIANT_LAYERS) {
        const crc = a.layerCrcs[layer];
        if (crc !== undefined && crc === b.layerCrcs[layer]) {
          failures.push(
            `${a.variant} and ${b.variant} ship the same adaptive ${layer} layer (no variant ribbon)`,
          );
        }
      }
    }
  }
  return failures;
}

/** The variant named in a CI artifact file name (`noli-<variant>-…`). */
export function variantOf(file: string): AppVariant {
  const variant = VARIANT_NAMES.find((name) => path.basename(file).startsWith(`noli-${name}-`));
  if (!variant) throw new Error(`${file}: cannot tell the variant from the file name`);
  return variant;
}

// ---------------------------------------------------------------------------
// iOS decision logic

/** The fields of `assetutil --info` entries this check reads. */
export interface AssetInfo {
  readonly AssetType?: string;
  readonly Name?: string;
  readonly Appearance?: string;
  readonly PixelWidth?: number;
  readonly "Color components"?: readonly number[];
}

export interface IosAppInput {
  readonly app: string;
  readonly variant: AppVariant;
  readonly infoPlist: Readonly<Record<string, unknown>>;
  /** assetutil --info output without its leading header object. */
  readonly assets: readonly AssetInfo[];
  readonly files: ReadonlySet<string>;
}

export const DARK_APPEARANCE = "UIAppearanceDark";
export const TINTED_APPEARANCE = "ISAppearanceTintable";

export function assessApp(input: IosAppInput): string[] {
  const failures: string[] = [];
  const plist = input.infoPlist;
  const expectedId = VARIANTS[input.variant].applicationId;
  if (plist.CFBundleIdentifier !== expectedId) {
    failures.push(`bundle id is ${String(plist.CFBundleIdentifier)}, expected ${expectedId}`);
  }
  const icons = plist.CFBundleIcons as
    { CFBundlePrimaryIcon?: { CFBundleIconName?: unknown } } | undefined;
  if (icons?.CFBundlePrimaryIcon?.CFBundleIconName !== "AppIcon") {
    failures.push("Info.plist does not name AppIcon as the primary icon");
  }

  const appIcon = input.assets.filter(
    (asset) => asset.Name === "AppIcon" && asset.AssetType === "Icon Image",
  );
  const appearances: readonly [string, (asset: AssetInfo) => boolean][] = [
    ["light", (asset) => asset.Appearance === undefined],
    ["dark", (asset) => asset.Appearance === DARK_APPEARANCE],
    ["tinted", (asset) => asset.Appearance === TINTED_APPEARANCE],
  ];
  for (const [label, matches] of appearances) {
    if (!appIcon.some((asset) => matches(asset) && asset.PixelWidth === 1024)) {
      failures.push(`Assets.car has no 1024 px ${label} AppIcon`);
    }
  }

  const logo = input.assets.filter((asset) => asset.Name === "SplashScreenLogo");
  if (!logo.some((asset) => asset.Appearance === undefined)) {
    failures.push("Assets.car has no light SplashScreenLogo");
  }
  if (!logo.some((asset) => asset.Appearance === DARK_APPEARANCE)) {
    failures.push("Assets.car has no dark SplashScreenLogo");
  }

  for (const [label, appearance, hex] of [
    ["light", undefined, BRAND_SPLASH_LIGHT],
    ["dark", DARK_APPEARANCE, BRAND_TILE],
  ] as const) {
    const color = input.assets.find(
      (asset) => asset.Name === "SplashScreenBackground" && asset.Appearance === appearance,
    )?.["Color components"];
    // sRGB components in 0..1; compare as 8-bit channels.
    const actual =
      color &&
      `#${color
        .slice(0, 3)
        .map((c) =>
          Math.round(c * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
    if (actual?.toLowerCase() !== hex.toLowerCase()) {
      failures.push(`${label} SplashScreenBackground is ${actual ?? "missing"}, expected ${hex}`);
    }
  }

  const storyboard = plist.UILaunchStoryboardName;
  if (typeof storyboard !== "string" || !input.files.has(`${storyboard}.storyboardc`)) {
    failures.push(`launch storyboard ${String(storyboard)} is not in the app`);
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Tool wiring

function aapt2(env: Env): string {
  const buildTools = path.join(androidHome(env), "build-tools");
  const version = env.ANDROID_BUILD_TOOLS_VERSION;
  const tool = version ? path.join(buildTools, version, "aapt2") : null;
  if (!tool || !existsSync(tool)) {
    throw new Error("Set ANDROID_BUILD_TOOLS_VERSION to an installed build-tools version.");
  }
  return tool;
}

export function readApk(apk: string, env: Env): AndroidApkInput {
  const tool = aapt2(env);
  const resources = parseResources(runChecked(tool, ["dump", "resources", apk]).stdout);
  const xmlTrees = new Map<string, string>();
  for (const launcher of ["mipmap/ic_launcher", "mipmap/ic_launcher_round"]) {
    for (const value of resources.byName.get(launcher) ?? []) {
      const file = resourceFile(value);
      if (file?.endsWith(".xml")) {
        xmlTrees.set(file, runChecked(tool, ["dump", "xmltree", "--file", file, apk]).stdout);
      }
    }
  }
  const zip = new ZipFile(apk);
  const crcs = new Map(zip.entries.map((entry) => [entry.name, entry.crc]));
  zip.close();
  return {
    apk,
    variant: variantOf(apk),
    packageName: runChecked(tool, ["dump", "packagename", apk]).stdout.trim(),
    resources,
    xmlTrees,
    crcs,
  };
}

export function readApp(app: string, variant: AppVariant): IosAppInput {
  const infoPlist = JSON.parse(
    runChecked("plutil", ["-convert", "json", "-o", "-", path.join(app, "Info.plist")]).stdout,
  ) as Record<string, unknown>;
  const info = JSON.parse(
    runChecked("xcrun", ["assetutil", "--info", path.join(app, "Assets.car")]).stdout,
  ) as AssetInfo[];
  const files = new Set(readdirSync(app));
  return { app, variant, infoPlist, assets: info.slice(1), files };
}

const USAGE = `Usage:
  bun scripts/check-built-brand.ts android <noli-<variant>-….apk>...
  bun scripts/check-built-brand.ts ios <variant> <App.app>`;

export interface MainOptions {
  readonly env?: Env;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

export function main(argv: readonly string[], options: MainOptions = {}): number {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? ((text: string) => console.log(text));
  const stderr = options.stderr ?? ((text: string) => console.error(text));
  const [platform, ...rest] = argv;
  try {
    if (platform === "android" && rest.length > 0) {
      const results = rest.map((apk) => assessApk(readApk(apk, env)));
      const failures = [
        ...results.flatMap((result) =>
          result.failures.map((failure) => `${result.apk}: ${failure}`),
        ),
        ...crossVariantFailures(results),
      ];
      for (const result of results) {
        stdout(
          `${result.apk} (${result.variant}): ${result.failures.length === 0 ? "OK" : "FAIL"}`,
        );
      }
      return report(failures, stdout, stderr);
    }
    const variant = rest[0] as AppVariant | undefined;
    if (platform === "ios" && rest.length === 2 && variant && variant in VARIANTS) {
      const app = rest[1] ?? "";
      const failures = assessApp(readApp(app, variant)).map((failure) => `${app}: ${failure}`);
      return report(failures, stdout, stderr);
    }
  } catch (error) {
    stderr(`check-built-brand: ${(error as Error).message}`);
    return 1;
  }
  stderr(USAGE);
  return 1;
}

function report(
  failures: readonly string[],
  stdout: (text: string) => void,
  stderr: (text: string) => void,
): number {
  for (const failure of failures) stderr(failure);
  stdout(failures.length === 0 ? "Brand icons and splash: OK" : `${failures.length} problem(s)`);
  return failures.length === 0 ? 0 : 1;
}
