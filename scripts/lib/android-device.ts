import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { VARIANTS } from "../../app.config";
import {
  appendRunLog,
  defaultHost,
  describeError,
  runChecked,
  variantForApplicationId,
  type Host,
} from "./devices";
import { androidHome, CommandError, PROJECT_ROOT, type Env } from "./process";

const SCRIPT = "android-device";
const USAGE = `Usage:
  bun scripts/android-device.ts list
  bun scripts/android-device.ts install <serial> <apk> [--reset]
  bun scripts/android-device.ts launch <serial> <package>
  bun scripts/android-device.ts smoke <serial> <apk> [--reset] [--output <dir>]`;

/** adb from $ANDROID_HOME/platform-tools when present, else adb on PATH. */
export function adbPath(env: Env): string {
  const home = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  const sdkAdb = home ? path.join(home, "platform-tools", "adb") : null;
  return sdkAdb && existsSync(sdkAdb) ? sdkAdb : "adb";
}

function compareVersions(a: string, b: string): number {
  const left = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** aapt2 from the newest installed build-tools. */
export function aapt2Path(env: Env): string {
  const buildTools = path.join(androidHome(env), "build-tools");
  const versions = existsSync(buildTools)
    ? readdirSync(buildTools).filter((version) =>
        existsSync(path.join(buildTools, version, "aapt2")),
      )
    : [];
  const newest = versions.sort(compareVersions).at(-1);
  if (!newest) {
    throw new Error(
      `No aapt2 under ${buildTools}; install build-tools: sdkmanager "build-tools;36.0.0".`,
    );
  }
  return path.join(buildTools, newest, "aapt2");
}

export interface AdbDevice {
  readonly serial: string;
  /** device | unauthorized | offline | ... */
  readonly state: string;
  /** `adb devices -l` qualifiers: product, model, device, transport_id, usb. */
  readonly qualifiers: Readonly<Record<string, string>>;
}

export function parseAdbDevices(stdout: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    // Skip the header and the daemon start-up notes ("* daemon started successfully").
    if (!trimmed || trimmed.startsWith("List of devices") || trimmed.startsWith("*")) continue;
    const [serial, state, ...rest] = trimmed.split(/\s+/);
    if (!serial || !state) continue;
    const qualifiers: Record<string, string> = {};
    for (const token of rest) {
      const colon = token.indexOf(":");
      if (colon > 0) qualifiers[token.slice(0, colon)] = token.slice(colon + 1);
    }
    devices.push({ serial, state, qualifiers });
  }
  return devices;
}

/** Package name from `aapt2 dump badging`. */
export function parseBadgingPackage(stdout: string): string {
  const match = /^package: name='([^']+)'/m.exec(stdout);
  if (!match?.[1]) throw new Error("aapt2 dump badging printed no package name.");
  return match[1];
}

const ELEMENT = /^(\s*)E: ([\w:.-]+) \(line=\d+\)$/;
// The key cannot contain `=` or `"`, so a value such as "a:b=c" never splits early.
const ATTRIBUTE = /^\s*A: (?:[^="\s]*:)?([A-Za-z_][\w.-]*)(?:\(0x[0-9a-fA-F]+\))?=(.*)$/;

function attributeValue(raw: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"/.exec(raw);
  if (quoted?.[1] !== undefined) return quoted[1].replace(/\\(.)/g, "$1");
  return raw.trim();
}

/**
 * `<application>`-level `<meta-data>` name -> value from
 * `aapt2 dump xmltree --file AndroidManifest.xml <apk>`. Meta-data nested in
 * activities or services is ignored.
 */
export function parseApplicationMetaData(xmltree: string): Map<string, string> {
  const stack: { readonly name: string; readonly indent: number }[] = [];
  const entries: Map<string, string>[] = [];
  let current: Map<string, string> | null = null;
  for (const line of xmltree.split("\n")) {
    const element = ELEMENT.exec(line);
    if (element) {
      const indent = element[1]?.length ?? 0;
      const name = element[2] ?? "";
      while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop();
      const parent = stack.at(-1)?.name;
      stack.push({ name, indent });
      current = name === "meta-data" && parent === "application" ? new Map() : null;
      if (current) entries.push(current);
      continue;
    }
    const attribute = ATTRIBUTE.exec(line);
    if (attribute && current) current.set(attribute[1] ?? "", attributeValue(attribute[2] ?? ""));
  }
  const metaData = new Map<string, string>();
  for (const entry of entries) {
    const name = entry.get("name");
    const value = entry.get("value");
    if (name !== undefined && value !== undefined) metaData.set(name, value);
  }
  return metaData;
}

export function apkPackageId(host: Host, apk: string): string {
  return parseBadgingPackage(
    runChecked(host, aapt2Path(host.env), ["dump", "badging", apk]).stdout,
  );
}

export function apkMetaData(host: Host, apk: string): Map<string, string> {
  return parseApplicationMetaData(
    runChecked(host, aapt2Path(host.env), ["dump", "xmltree", "--file", "AndroidManifest.xml", apk])
      .stdout,
  );
}

export interface AndroidDeviceInfo {
  readonly model: string;
  readonly osVersion: string;
}

export function androidDeviceInfo(host: Host, serial: string): AndroidDeviceInfo {
  const prop = (name: string) =>
    runChecked(host, adbPath(host.env), ["-s", serial, "shell", "getprop", name]).stdout.trim();
  return {
    model: prop("ro.product.model"),
    osVersion: `Android ${prop("ro.build.version.release")} (API ${prop("ro.build.version.sdk")})`,
  };
}

export class UpdateIncompatibleError extends Error {
  constructor(packageId: string, serial: string, apk: string) {
    super(
      `${packageId} on ${serial} is signed with a different key than ${apk} ` +
        `(INSTALL_FAILED_UPDATE_INCOMPATIBLE). Replacing it requires uninstalling first, and ` +
        `uninstalling deletes the app's data: its mesh identity (the device must be re-paired) ` +
        `and unsent drafts. Install an APK signed with the installed key, or re-run with ` +
        `--reset to uninstall and lose that data.`,
    );
    this.name = "UpdateIncompatibleError";
  }
}

/**
 * `adb install -r`; uninstalls an incompatibly signed build only with `reset`.
 * Returns true when it uninstalled first. `packageId` comes from apkPackageId().
 */
export function installApk(
  host: Host,
  serial: string,
  apk: string,
  packageId: string,
  options: { readonly reset: boolean },
): boolean {
  const adb = adbPath(host.env);
  const args = ["-s", serial, "install", "-r", apk];
  const result = host.run(adb, args);
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.status === 0 && !output.includes("Failure [")) return false;
  if (!output.includes("INSTALL_FAILED_UPDATE_INCOMPATIBLE")) {
    throw new CommandError([adb, ...args].join(" "), result);
  }
  if (!options.reset) throw new UpdateIncompatibleError(packageId, serial, apk);
  host.err(`--reset: uninstalling ${packageId} from ${serial}; its data is deleted.`);
  runChecked(host, adb, ["-s", serial, "uninstall", packageId]);
  runChecked(host, adb, ["-s", serial, "install", apk]);
  return true;
}

/**
 * Starts the launcher activity. Expo generates `<package>.MainActivity` with the
 * Android namespace equal to the package, so `<package>/.MainActivity` resolves.
 */
export function launchApp(host: Host, serial: string, packageId: string): void {
  const args = ["-s", serial, "shell", "am", "start", "-W", "-n", `${packageId}/.MainActivity`];
  const result = runChecked(host, adbPath(host.env), args);
  // `am start` reports a missing activity on stdout and may still exit 0.
  if (/^Error/m.test(`${result.stdout}\n${result.stderr}`)) {
    throw new Error(`am start ${packageId}/.MainActivity failed:\n${result.stdout.trim()}`);
  }
}

/**
 * Maestro smoke. Release builds embed their JS and run e2e/smoke.yaml, then
 * e2e/nav-map.yaml (every screen-map route by its link in the variant's
 * scheme) in the same invocation; the development dev client loads JS from
 * Metro (`bun run start` on the development machine), which `adb reverse` exposes to the
 * device as localhost:8081. `outputDir` receives Maestro's screenshots and logs.
 */
export function runSmoke(
  host: Host,
  serial: string,
  packageId: string,
  outputDir: string | undefined,
): void {
  const maestroArgs = ["--device", serial, "test"];
  if (outputDir) maestroArgs.push("--test-output-dir", path.resolve(outputDir));
  maestroArgs.push("-e", `APP_ID=${packageId}`);
  const variant = variantForApplicationId(packageId);
  if (variant === "development") {
    runChecked(host, adbPath(host.env), ["-s", serial, "reverse", "tcp:8081", "tcp:8081"]);
    // The flow puts it into a deep-link query string.
    const url = encodeURIComponent("http://localhost:8081");
    maestroArgs.push("-e", `DEV_SERVER_URL=${url}`, "e2e/smoke-dev-client.yaml");
  } else if (variant) {
    maestroArgs.push("-e", `SCHEME=${VARIANTS[variant].scheme}`, "e2e/smoke.yaml");
    maestroArgs.push("e2e/nav-map.yaml");
  } else {
    // Not a Noli package id, so no known link scheme: the smoke flow only.
    maestroArgs.push("e2e/smoke.yaml");
  }
  runChecked(host, "maestro", maestroArgs, { cwd: PROJECT_ROOT, inherit: true });
}

function list(host: Host): void {
  const devices = parseAdbDevices(runChecked(host, adbPath(host.env), ["devices", "-l"]).stdout);
  if (devices.length === 0) {
    host.out("No Android devices attached (adb devices -l).");
    return;
  }
  for (const device of devices) {
    if (device.state !== "device") {
      const hint =
        device.state === "unauthorized" ? " (accept the USB debugging prompt on the phone)" : "";
      host.out(`${device.serial}\t${device.state}${hint}`);
      continue;
    }
    const info = androidDeviceInfo(host, device.serial);
    host.out(`${device.serial}\t${info.model}\t${info.osVersion}\t${device.state}`);
  }
}

export function main(argv: readonly string[], host: Host = defaultHost()): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { reset: { type: "boolean", default: false }, output: { type: "string" } },
      allowPositionals: true,
    });
  } catch (error) {
    host.err(`${describeError(error)}\n${USAGE}`);
    return 1;
  }
  const [action, serial, target, ...extra] = parsed.positionals;
  if (action === "list" && serial === undefined) {
    try {
      list(host);
      return 0;
    } catch (error) {
      host.err(describeError(error));
      return 1;
    }
  }
  const known = action === "install" || action === "launch" || action === "smoke";
  if (!known || !serial || !target || extra.length > 0) {
    host.err(USAGE);
    return 1;
  }
  let info: AndroidDeviceInfo | null = null;
  let packageId: string | null = action === "launch" ? target : null;
  try {
    info = androidDeviceInfo(host, serial);
    if (action === "launch") {
      launchApp(host, serial, target);
      host.out(`Launched ${target} on ${serial} (${info.model}, ${info.osVersion}).`);
    } else {
      packageId = apkPackageId(host, target);
      installApk(host, serial, target, packageId, { reset: parsed.values.reset });
      host.out(`Installed ${packageId} on ${serial} (${info.model}, ${info.osVersion}).`);
      if (action === "smoke") runSmoke(host, serial, packageId, parsed.values.output);
    }
    appendRunLog(host, {
      script: SCRIPT,
      action,
      device: serial,
      model: info.model,
      osVersion: info.osVersion,
      variant: packageId ? variantForApplicationId(packageId) : null,
      result: "ok",
    });
    return 0;
  } catch (error) {
    host.err(describeError(error));
    appendRunLog(host, {
      script: SCRIPT,
      action,
      device: serial,
      model: info?.model ?? null,
      osVersion: info?.osVersion ?? null,
      variant: packageId ? variantForApplicationId(packageId) : null,
      result: "failed",
      error: describeError(error),
    });
    return 1;
  }
}
