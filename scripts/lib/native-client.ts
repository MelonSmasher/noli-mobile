// Staleness check and ensure flow adapted from T3 Code scripts/mobile-native-client.ts
// (MIT License, Copyright (c) 2026 T3 Tools Inc.; https://github.com/pingdotgg/t3code).
// Rewritten without Effect; compares the embedded NOLI_NATIVE_FINGERPRINT instead
// of T3's binary-hash record.
import path from "node:path";

import { VARIANTS } from "../../app.config";
import { aapt2Path, adbPath, apkMetaData, apkPackageId, installApk } from "./android-device";
import {
  buildEnv,
  defaultHost,
  describeError,
  podInstall,
  prebuild,
  runChecked,
  withTempDir,
  xcodeProjectName,
  type Host,
  type Platform,
} from "./devices";
import { findIosDevice, listIosDevices } from "./ios-device";
import { androidHome, CommandError, PROJECT_ROOT } from "./process";

/** Info.plist key and Android meta-data name written by plugins/withNativeFingerprint.cjs. */
export const FINGERPRINT_KEY = "NOLI_NATIVE_FINGERPRINT";
const APP_ID = VARIANTS.development.applicationId;
const FINGERPRINT_PATTERN = /^[a-f0-9]{40,64}$/;
const METRO_NEXT = "Start Metro: bun run start";
const USAGE =
  "Usage: bun scripts/native-client.ts check|ensure ios|android <simulator udid | adb serial>";

export type ClientStatus = "compatible" | "stale" | "missing";

export interface Installed {
  readonly present: boolean;
  /** null when the app is absent or was built without the fingerprint plugin. */
  readonly fingerprint: string | null;
}

export function classify(expected: string, installed: Installed): ClientStatus {
  if (!installed.present) return "missing";
  return installed.fingerprint === expected ? "compatible" : "stale";
}

export interface Report {
  readonly status: ClientStatus;
  readonly platform: Platform;
  readonly device: string;
  readonly expected: string;
  readonly installed: string | null;
  readonly rebuilt?: boolean;
  readonly next: string;
}

export class PhysicalIphoneError extends Error {
  constructor(udid: string) {
    super(
      `${udid} is a physical iPhone. Its installed Info.plist cannot be read without a native ` +
        `module, so the dev client's fingerprint is unknown. Use ` +
        `\`bun scripts/ios-device.ts install ${udid}\`, which always rebuilds.`,
    );
    this.name = "PhysicalIphoneError";
  }
}

/**
 * The @expo/fingerprint hash for `platform`, computed by Node in a child process
 * exactly as plugins/withNativeFingerprint.cjs computes it during prebuild.
 */
export function computeFingerprint(host: Host, platform: Platform): string {
  const script =
    "require('expo/fingerprint').createFingerprintAsync(process.cwd(), " +
    "{ platforms: [process.argv[1]], silent: true })" +
    `.then((fp) => console.log('${FINGERPRINT_KEY}=' + fp.hash))` +
    ".catch((error) => { console.error(error); process.exitCode = 1; });";
  const output = runChecked(host, "node", ["-e", script, platform], {
    cwd: PROJECT_ROOT,
    // Same environment as ensure's prebuild, so the hash equals the embedded one.
    env: buildEnv(host.env, "development", null),
  }).stdout;
  const hash = output
    .split("\n")
    .find((line) => line.startsWith(`${FINGERPRINT_KEY}=`))
    ?.slice(FINGERPRINT_KEY.length + 1)
    .trim();
  if (!hash || !FINGERPRINT_PATTERN.test(hash)) {
    throw new Error(`@expo/fingerprint returned no ${platform} hash:\n${output.trim()}`);
  }
  return hash;
}

interface Simulator {
  readonly udid: string;
  readonly state: string;
  readonly name: string;
}

export function parseSimulators(json: string): Simulator[] {
  const parsed = JSON.parse(json) as { devices?: Record<string, Simulator[]> };
  return Object.values(parsed.devices ?? {}).flat();
}

/** Only booted simulators and connected adb devices can be inspected. */
export function validateTarget(host: Host, platform: Platform, device: string): void {
  if (platform === "android") {
    const state = host.run(adbPath(host.env), ["-s", device, "get-state"]);
    if (state.status !== 0 || state.stdout.trim() !== "device") {
      throw new Error(
        `adb device ${device} is not connected (${(state.stderr || state.stdout).trim()}); ` +
          "see: bun scripts/android-device.ts list",
      );
    }
    return;
  }
  const simulators = parseSimulators(
    runChecked(host, "xcrun", ["simctl", "list", "devices", "--json"]).stdout,
  );
  const simulator = simulators.find((entry) => entry.udid === device);
  if (simulator) {
    if (simulator.state !== "Booted") {
      throw new Error(
        `Simulator ${simulator.name} is ${simulator.state}; run: xcrun simctl boot ${device}`,
      );
    }
    return;
  }
  if (findIosDevice(listIosDevices(host), device)?.reality === "physical") {
    throw new PhysicalIphoneError(device);
  }
  throw new Error(`No iOS simulator or paired device with UDID ${device}.`);
}

function readIosFingerprint(host: Host, udid: string): Installed {
  const apps = runChecked(host, "xcrun", ["simctl", "listapps", udid]).stdout;
  const key = new RegExp(`^\\s*"${APP_ID.replace(/\./g, "\\.")}"\\s*=`, "m");
  if (!key.test(apps)) return { present: false, fingerprint: null };
  const container = runChecked(host, "xcrun", [
    "simctl",
    "get_app_container",
    udid,
    APP_ID,
    "app",
  ]).stdout.trim();
  const plist = path.join(container, "Info.plist");
  const result = host.run("plutil", ["-extract", FINGERPRINT_KEY, "raw", "-o", "-", plist]);
  if (result.status !== 0) {
    if (/No value at that key path/.test(result.stderr + result.stdout)) {
      return { present: true, fingerprint: null };
    }
    throw new CommandError(`plutil -extract ${FINGERPRINT_KEY} raw ${plist}`, result);
  }
  return { present: true, fingerprint: result.stdout.trim() };
}

/** The base APK path from `pm path`; split APKs carry no manifest meta-data of the app. */
export function baseApkPath(pmPath: string): string | null {
  const apks = pmPath
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("package:"))
    .map((line) => line.slice("package:".length));
  return apks.find((apk) => apk.endsWith("/base.apk")) ?? apks[0] ?? null;
}

function readAndroidFingerprint(host: Host, serial: string): Installed {
  const adb = adbPath(host.env);
  const packages = runChecked(host, adb, ["-s", serial, "shell", "pm", "list", "packages", APP_ID]);
  if (!packages.stdout.split("\n").some((line) => line.trim() === `package:${APP_ID}`)) {
    return { present: false, fingerprint: null };
  }
  const remote = baseApkPath(
    runChecked(host, adb, ["-s", serial, "shell", "pm", "path", APP_ID]).stdout,
  );
  if (!remote) throw new Error(`pm path ${APP_ID} printed no APK path.`);
  return withTempDir("noli-native-client-", (dir) => {
    const local = path.join(dir, "base.apk");
    runChecked(host, adb, ["-s", serial, "pull", remote, local]);
    return { present: true, fingerprint: apkMetaData(host, local).get(FINGERPRINT_KEY) ?? null };
  });
}

export function readInstalledFingerprint(
  host: Host,
  platform: Platform,
  device: string,
): Installed {
  return platform === "ios"
    ? readIosFingerprint(host, device)
    : readAndroidFingerprint(host, device);
}

/** Major version from `java -version` ("21.0.12.1", "27", legacy "1.8.0_311"). */
export function javaMajorVersion(output: string): number | null {
  const match = /version "(\d+)(?:\.(\d+))?/.exec(output);
  if (!match?.[1]) return null;
  const major = Number(match[1]);
  return major === 1 && match[2] ? Number(match[2]) : major;
}

export function assertJdk21(host: Host): void {
  const javaHome = host.env.JAVA_HOME;
  const java = javaHome ? path.join(javaHome, "bin", "java") : "java";
  const result = host.run(java, ["-version"]);
  const major = result.status === 0 ? javaMajorVersion(result.stderr + result.stdout) : null;
  if (major === 21) return;
  const found = major === null ? "no usable java" : `JDK ${major}`;
  const source = javaHome ? `JAVA_HOME (${javaHome})` : "java on PATH (JAVA_HOME unset)";
  throw new Error(
    `Gradle for this project runs on JDK 21, but ${source} is ${found}. Set ` +
      'JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home".',
  );
}

function buildAndInstall(host: Host, platform: Platform, device: string): void {
  const env = buildEnv(host.env, "development", null);
  if (platform === "android") {
    androidHome(host.env);
    aapt2Path(host.env);
    assertJdk21(host);
  }
  prebuild(host, platform, env);
  if (platform === "ios") {
    podInstall(host, env);
    const name = xcodeProjectName("development");
    withTempDir("noli-native-client-", (derivedData) => {
      runChecked(
        host,
        "xcodebuild",
        [
          "-workspace",
          path.join(PROJECT_ROOT, "ios", `${name}.xcworkspace`),
          "-scheme",
          name,
          "-configuration",
          "Debug",
          "-sdk",
          "iphonesimulator",
          "-destination",
          `id=${device}`,
          "-derivedDataPath",
          derivedData,
          "build",
        ],
        { cwd: PROJECT_ROOT, env, inherit: true },
      );
      const app = path.join(
        derivedData,
        "Build",
        "Products",
        "Debug-iphonesimulator",
        `${name}.app`,
      );
      runChecked(host, "xcrun", ["simctl", "install", device, app], { inherit: true });
    });
    return;
  }
  const androidDir = path.join(PROJECT_ROOT, "android");
  runChecked(host, path.join(androidDir, "gradlew"), ["assembleDebug"], {
    cwd: androidDir,
    env,
    inherit: true,
  });
  const apk = path.join(androidDir, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
  const packageId = apkPackageId(host, apk);
  if (packageId !== APP_ID) throw new Error(`${apk} is ${packageId}, expected ${APP_ID}.`);
  installApk(host, device, apk, packageId, { reset: false });
}

export function check(host: Host, platform: Platform, device: string): Report {
  validateTarget(host, platform, device);
  const expected = computeFingerprint(host, platform);
  const installed = readInstalledFingerprint(host, platform, device);
  const status = classify(expected, installed);
  return {
    status,
    platform,
    device,
    expected,
    installed: installed.fingerprint,
    next:
      status === "compatible"
        ? METRO_NEXT
        : `bun scripts/native-client.ts ensure ${platform} ${device}`,
  };
}

/** Rebuilds and installs the development client only when it is missing or stale. */
export function ensure(host: Host, platform: Platform, device: string): Report {
  const before = check(host, platform, device);
  if (before.status === "compatible") return { ...before, rebuilt: false };
  host.err(`Development client is ${before.status}; building and installing it...`);
  buildAndInstall(host, platform, device);
  const installed = readInstalledFingerprint(host, platform, device);
  if (computeFingerprint(host, platform) !== before.expected) {
    throw new Error(
      "Native inputs changed during the build, so the installed client may not match them. " +
        "Run ensure again.",
    );
  }
  if (classify(before.expected, installed) !== "compatible") {
    throw new Error(
      `The installed build reports ${FINGERPRINT_KEY}=${installed.fingerprint ?? "(none)"}, ` +
        `expected ${before.expected}.`,
    );
  }
  return {
    status: "compatible",
    platform,
    device,
    expected: before.expected,
    installed: installed.fingerprint,
    rebuilt: true,
    next: METRO_NEXT,
  };
}

/** Exit 0 compatible, 2 stale or missing (check only), 1 error. */
export function main(argv: readonly string[], host: Host = defaultHost()): number {
  const [mode, platform, device, ...extra] = argv;
  if (
    (mode !== "check" && mode !== "ensure") ||
    (platform !== "ios" && platform !== "android") ||
    !device ||
    extra.length > 0
  ) {
    host.err(USAGE);
    return 1;
  }
  try {
    const report =
      mode === "check" ? check(host, platform, device) : ensure(host, platform, device);
    host.out(JSON.stringify(report));
    return report.status === "compatible" ? 0 : 2;
  } catch (error) {
    host.err(describeError(error));
    return 1;
  }
}
