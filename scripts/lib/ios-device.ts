import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  resolveAppVariant,
  resolveIosTeam,
  VARIANTS,
  type AppVariant,
  type IosSigningTeam,
  type IosTeamKind,
} from "../../app.config";
import {
  appendRunLog,
  buildEnv,
  cacheDir,
  defaultHost,
  describeError,
  podInstall,
  prebuild,
  runChecked,
  withTempDir,
  xcodeProjectName,
  type Host,
} from "./devices";
import { PROJECT_ROOT, type Env } from "./process";

// The list the Personal Team plugin strips, so the check and the strip agree.
const { PAID_ONLY_ENTITLEMENTS } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("../../plugins/withoutIosPersonalTeamCapabilities.cjs") as {
    readonly PAID_ONLY_ENTITLEMENTS: readonly string[];
  };

const SCRIPT = "ios-device";
const USAGE = `Usage (NOLI_IOS_TEAM_ID=<team id> [NOLI_IOS_TEAM_KIND=paid|personal] for install and test):
  bun scripts/ios-device.ts list
  bun scripts/ios-device.ts install <udid> [--variant development|preview|production] [--configuration Debug|Release]
  bun scripts/ios-device.ts test <udid> [--variant ...]   (Release build; default variant preview)
  bun scripts/ios-device.ts status <udid> [--variant ...]`;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface IosDevice {
  /** CoreDevice identifier (devicectl only). */
  readonly identifier: string;
  /** Hardware UDID: what `xcodebuild -destination id=` and devicectl `--device` accept. */
  readonly udid: string;
  readonly name: string;
  readonly model: string;
  readonly osVersion: string;
  /** "physical" for a phone, "simulated" for a simulator devicectl knows about. */
  readonly reality: string;
  /** connected | disconnected | unavailable */
  readonly connectionState: string;
  readonly pairingState: string;
  readonly transportType: string | null;
  readonly developerModeStatus: string | null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(...values: unknown[]): string | null {
  for (const value of values) if (typeof value === "string" && value !== "") return value;
  return null;
}

/**
 * Devices from `xcrun devicectl list devices --json-output <file>`. devicectl
 * 642 (Xcode 27) adds a `properties` dictionary and deprecates
 * hardwareProperties/deviceProperties/connectionProperties; read both.
 */
export function parseDevicectlDevices(json: string): IosDevice[] {
  const parsed = record(JSON.parse(json));
  if (record(parsed.info).outcome !== "success") {
    throw new Error(`devicectl list devices did not succeed: ${json.slice(0, 500)}`);
  }
  const devices = record(parsed.result).devices;
  if (!Array.isArray(devices)) throw new Error("devicectl JSON has no result.devices array.");
  return devices.map((entry) => {
    const device = record(entry);
    const properties = record(device.properties);
    const hardware = record(properties.hardware);
    const software = record(properties.software);
    const state = record(properties.state);
    const connection = record(properties.connection);
    const legacyHardware = record(device.hardwareProperties);
    const legacyDevice = record(device.deviceProperties);
    const legacyConnection = record(device.connectionProperties);
    const identifier = text(device.identifier) ?? "";
    const platform = text(hardware.platform, legacyHardware.platform) ?? "iOS";
    const osVersion = text(
      record(software.osVersionNumber).stringValue,
      legacyDevice.osVersionNumber,
    );
    return {
      identifier,
      udid: text(hardware.udid, legacyHardware.udid) ?? identifier,
      name: text(state.name, legacyDevice.name) ?? "(unnamed)",
      model:
        text(
          hardware.marketingName,
          legacyHardware.marketingName,
          hardware.productType,
          legacyHardware.productType,
        ) ?? "unknown model",
      osVersion: osVersion ? `${platform} ${osVersion}` : `${platform} (version unknown)`,
      reality: text(hardware.reality, legacyHardware.reality) ?? "unknown",
      connectionState: text(connection.state, legacyConnection.tunnelState) ?? "unknown",
      pairingState: text(connection.pairingState, legacyConnection.pairingState) ?? "unknown",
      transportType: text(connection.transportType, legacyConnection.transportType),
      developerModeStatus: text(state.developerModeStatus, legacyDevice.developerModeStatus),
    };
  });
}

export function listIosDevices(host: Host): IosDevice[] {
  return withTempDir("noli-devicectl-", (dir) => {
    const file = path.join(dir, "devices.json");
    runChecked(host, "xcrun", ["devicectl", "list", "devices", "--json-output", file]);
    return parseDevicectlDevices(readFileSync(file, "utf8"));
  });
}

export function findIosDevice(devices: readonly IosDevice[], id: string): IosDevice | null {
  return devices.find((device) => device.udid === id || device.identifier === id) ?? null;
}

export interface ProvisioningProfile {
  readonly uuid: string;
  readonly name: string;
  readonly teamId: string | null;
  readonly createdAt: Date | null;
  readonly expiresAt: Date;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Top-level keys of the XML plist printed by `security cms -D -i embedded.mobileprovision`. */
export function parseProvisioningProfile(xml: string): ProvisioningProfile {
  const value = (key: string, type: string) =>
    new RegExp(`<key>${key}</key>\\s*<${type}>([^<]*)</${type}>`).exec(xml)?.[1];
  const expiration = value("ExpirationDate", "date");
  const creation = value("CreationDate", "date");
  const uuid = value("UUID", "string");
  const expiresAt = expiration ? new Date(expiration) : null;
  if (!expiresAt || Number.isNaN(expiresAt.getTime()) || !uuid) {
    throw new Error("The embedded provisioning profile has no ExpirationDate or UUID.");
  }
  const createdAt = creation ? new Date(creation) : null;
  const team = /<key>TeamIdentifier<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1];
  return {
    uuid,
    name: decodeXml(value("Name", "string") ?? ""),
    teamId: team ?? null,
    createdAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : null,
    expiresAt,
  };
}

/**
 * Keys of the top-level dictionary of an XML plist, such as
 * `codesign -d --entitlements - --xml` prints. Keys of nested dictionaries
 * are skipped.
 */
export function plistTopLevelKeys(xml: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  for (const match of xml.matchAll(/<(\/?)(dict|key)(\s*\/)?>(?:([^<]*)<\/key>)?/g)) {
    const [, closing, tag, selfClosing, key] = match;
    if (tag === "dict") {
      if (selfClosing) continue;
      depth += closing ? -1 : 1;
    } else if (!closing && depth === 1 && key !== undefined) {
      keys.push(decodeXml(key));
    }
  }
  return keys;
}

export type ProfileState = "expired" | "expiring" | "valid";

/**
 * A Personal Team's profiles last 7 days, so a personal build re-signs once
 * less than 24 hours remain. A paid team's Xcode-managed profiles last a
 * year and are only "expired" or "valid".
 */
export function profileState(expiresAt: Date, now: Date, kind: IosTeamKind): ProfileState {
  const remaining = expiresAt.getTime() - now.getTime();
  if (remaining <= 0) return "expired";
  if (kind === "personal" && remaining < DAY_MS) return "expiring";
  return "valid";
}

/** Longest lifetime Apple gives a Personal Team profile; paid profiles run a year. */
const PERSONAL_PROFILE_DAYS = 7;

export function describeExpiry(expiresAt: Date, now: Date): string {
  const days = (expiresAt.getTime() - now.getTime()) / DAY_MS;
  return days > 0
    ? `expires ${expiresAt.toISOString()} (${days.toFixed(1)} days left)`
    : `expired ${expiresAt.toISOString()} (${(-days).toFixed(1)} days ago)`;
}

export interface SigningRecord {
  readonly udid: string;
  readonly variant: AppVariant;
  readonly bundleId: string;
  readonly teamId: string;
  readonly teamKind: IosTeamKind;
  readonly profileUuid: string;
  readonly profileName: string;
  readonly expiresAt: string;
  readonly recordedAt: string;
}

export function signingRecordPath(host: Host, udid: string, variant: AppVariant): string {
  return path.join(cacheDir(host), "ios-device", `${udid}-${variant}.json`);
}

export function readSigningRecord(
  host: Host,
  udid: string,
  variant: AppVariant,
): SigningRecord | null {
  const file = signingRecordPath(host, udid, variant);
  if (!existsSync(file)) return null;
  const parsed = record(JSON.parse(readFileSync(file, "utf8")));
  const expiresAt = text(parsed.expiresAt);
  const profileUuid = text(parsed.profileUuid);
  if (!expiresAt || Number.isNaN(Date.parse(expiresAt)) || !profileUuid) {
    throw new Error(`${file} is malformed; delete it and run install again.`);
  }
  // Records written before team kinds were all Personal Team.
  const teamKind: IosTeamKind = parsed.teamKind === "paid" ? "paid" : "personal";
  return { ...(parsed as unknown as SigningRecord), teamKind };
}

/**
 * Xcode keeps the profile it fetched and reuses it until it expires. Removing
 * the cached copy makes `-allowProvisioningUpdates` fetch a fresh 7-day
 * Personal Team one.
 */
function forgetCachedProfile(host: Host, profileUuid: string): void {
  if (!/^[0-9A-Fa-f-]{36}$/.test(profileUuid)) return;
  for (const dir of [
    path.join(host.home, "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles"),
    path.join(host.home, "Library", "MobileDevice", "Provisioning Profiles"),
  ]) {
    rmSync(path.join(dir, `${profileUuid}.mobileprovision`), { force: true });
  }
}

export interface Target {
  readonly device: IosDevice;
  readonly variant: AppVariant;
  readonly configuration: "Debug" | "Release";
  readonly teamId: string;
  readonly teamKind: IosTeamKind;
  readonly bundleId: string;
  /** Kept between runs so rebuilds after `prebuild --clean` stay incremental. */
  readonly derivedData: string;
  readonly app: string;
}

export function deviceTarget(
  host: Host,
  device: IosDevice,
  variant: AppVariant,
  configuration: "Debug" | "Release",
  team: IosSigningTeam,
): Target {
  const derivedData = path.join(cacheDir(host), "ios-device", `DerivedData-${variant}`);
  return {
    device,
    variant,
    configuration,
    teamId: team.teamId,
    teamKind: team.kind,
    bundleId: team.bundleIdentifier ?? VARIANTS[variant].applicationId,
    derivedData,
    app: path.join(
      derivedData,
      "Build",
      "Products",
      `${configuration}-iphoneos`,
      `${xcodeProjectName(variant)}.app`,
    ),
  };
}

/**
 * Before a Personal Team build: re-sign when the recorded profile expired or
 * expires within 24 hours. Paid-team profiles last a year and Xcode renews
 * them itself, so a paid build only reports the recorded expiry.
 */
function prepareSigning(host: Host, target: Target): void {
  const previous = readSigningRecord(host, target.device.udid, target.variant);
  if (!previous) return;
  const expiresAt = new Date(previous.expiresAt);
  host.out(`Recorded profile ${describeExpiry(expiresAt, host.now())}.`);
  if (target.teamKind !== "personal") return;
  const state = profileState(expiresAt, host.now(), "personal");
  if (state === "valid") return;
  host.out(
    `Profile ${state === "expired" ? "has expired" : "expires within 24 hours"}; re-signing: ` +
      `removing Xcode's cached copy ${previous.profileUuid} so -allowProvisioningUpdates ` +
      `issues a new one.`,
  );
  forgetCachedProfile(host, previous.profileUuid);
}

/**
 * After building: the app must be signed by the requested team and carry the
 * entitlements the team kind allows. A paid build keeps every entitlement the
 * prebuild declared; a Personal Team build carries none of the paid-only ones.
 */
function verifyEntitlements(host: Host, target: Target): void {
  const name = xcodeProjectName(target.variant);
  const declaredFile = path.join(PROJECT_ROOT, "ios", name, `${name}.entitlements`);
  const declared = Object.keys(
    record(
      JSON.parse(runChecked(host, "plutil", ["-convert", "json", "-o", "-", declaredFile]).stdout),
    ),
  );
  const signed = plistTopLevelKeys(
    runChecked(host, "codesign", ["-d", "--entitlements", "-", "--xml", target.app]).stdout,
  );
  host.out(`Signed entitlements: ${signed.join(", ") || "(none)"}.`);
  if (target.teamKind === "paid") {
    const missing = declared.filter((key) => !signed.includes(key));
    if (missing.length > 0) {
      throw new Error(
        `The signed app lacks entitlements the build declared: ${missing.join(", ")}. ` +
          "Check the App ID's capabilities for the paid team.",
      );
    }
  } else {
    const paidOnly = PAID_ONLY_ENTITLEMENTS.filter((key) => signed.includes(key));
    if (paidOnly.length > 0) {
      throw new Error(
        `A Personal Team build carries paid-only entitlements: ${paidOnly.join(", ")}.`,
      );
    }
  }
}

/** After building: check the embedded profile, record it and print its expiry. */
function recordSigning(host: Host, target: Target): ProvisioningProfile {
  const profilePath = path.join(target.app, "embedded.mobileprovision");
  const profile = parseProvisioningProfile(
    runChecked(host, "security", ["cms", "-D", "-i", profilePath]).stdout,
  );
  const now = host.now();
  host.out(`Provisioning profile "${profile.name}" ${describeExpiry(profile.expiresAt, now)}.`);
  if (profile.teamId !== target.teamId) {
    throw new Error(
      `Xcode signed the app with team ${profile.teamId ?? "(none)"}, not NOLI_IOS_TEAM_ID ${target.teamId}.`,
    );
  }
  const state = profileState(profile.expiresAt, now, target.teamKind);
  if (state === "expired") {
    throw new Error(
      "Xcode signed the app with an expired profile; open Xcode → Settings → Accounts.",
    );
  }
  const lifetimeDays =
    profile.createdAt === null
      ? null
      : (profile.expiresAt.getTime() - profile.createdAt.getTime()) / DAY_MS;
  if (
    target.teamKind === "paid" &&
    (lifetimeDays === null || lifetimeDays <= PERSONAL_PROFILE_DAYS)
  ) {
    throw new Error(
      `The profile lasts ${lifetimeDays === null ? "an unknown time" : `${lifetimeDays.toFixed(1)} days`}, ` +
        "as a Personal Team's does, not a paid team's year. Set NOLI_IOS_TEAM_KIND=personal " +
        "for a free Apple ID, or renew the Apple Developer Program membership.",
    );
  }
  if (state === "expiring") {
    host.err("Warning: the new profile expires within 24 hours; the app stops launching then.");
  }
  verifyEntitlements(host, target);
  const signing: SigningRecord = {
    udid: target.device.udid,
    variant: target.variant,
    bundleId: target.bundleId,
    teamId: target.teamId,
    teamKind: target.teamKind,
    profileUuid: profile.uuid,
    profileName: profile.name,
    expiresAt: profile.expiresAt.toISOString(),
    recordedAt: now.toISOString(),
  };
  const file = signingRecordPath(host, target.device.udid, target.variant);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(signing, null, 2)}\n`);
  return profile;
}

function xcodebuildArgs(target: Target, scheme: string): string[] {
  return [
    "-workspace",
    path.join(PROJECT_ROOT, "ios", `${xcodeProjectName(target.variant)}.xcworkspace`),
    "-scheme",
    scheme,
    "-configuration",
    target.configuration,
    "-destination",
    `id=${target.device.udid}`,
    "-derivedDataPath",
    target.derivedData,
    "-allowProvisioningUpdates",
    // Registers the phone with the signing team on first use.
    "-allowProvisioningDeviceRegistration",
    `DEVELOPMENT_TEAM=${target.teamId}`,
  ];
}

function prepareProject(host: Host, target: Target): Env {
  const env = buildEnv(host.env, target.variant, {
    teamId: target.teamId,
    kind: target.teamKind,
    bundleId:
      target.bundleId === VARIANTS[target.variant].applicationId ? undefined : target.bundleId,
  });
  prepareSigning(host, target);
  prebuild(host, "ios", env);
  podInstall(host, env);
  return env;
}

export function install(host: Host, target: Target): void {
  const env = prepareProject(host, target);
  const scheme = xcodeProjectName(target.variant);
  runChecked(host, "xcodebuild", [...xcodebuildArgs(target, scheme), "build"], {
    cwd: PROJECT_ROOT,
    env,
    inherit: true,
  });
  recordSigning(host, target);
  const device = ["--device", target.device.udid];
  runChecked(host, "xcrun", ["devicectl", "device", "install", "app", ...device, target.app], {
    inherit: true,
  });
  runChecked(
    host,
    "xcrun",
    ["devicectl", "device", "process", "launch", ...device, target.bundleId],
    { inherit: true },
  );
}

/**
 * XCUITest smoke on the phone. The smoke cold-launches the app and expects
 * Home, so the app must carry its JavaScript: a Debug dev client opens the
 * dev launcher instead (on a fresh install it has no bundle and no Metro URL).
 * The app is built for testing, refused unless it embeds main.jsbundle, and
 * then tested; `xcodebuild test-without-building` installs it on the phone.
 */
export function test(host: Host, target: Target): void {
  if (target.configuration !== "Release") {
    throw new Error(
      "The device smoke needs a Release build with an embedded bundle; a Debug dev client " +
        "opens the dev launcher, not Home.",
    );
  }
  const env = prepareProject(host, target);
  const args = xcodebuildArgs(target, "NoliUITests");
  const options = { cwd: PROJECT_ROOT, env, inherit: true };
  runChecked(host, "xcodebuild", [...args, "build-for-testing"], options);
  if (!existsSync(path.join(target.app, "main.jsbundle"))) {
    throw new Error(
      `${target.app} embeds no main.jsbundle, so the smoke could not reach Home without Metro.`,
    );
  }
  recordSigning(host, target);
  runChecked(host, "xcodebuild", [...args, "test-without-building"], options);
}

/**
 * Exit 0 when every recorded profile is usable, 2 otherwise: a Personal
 * Team profile with less than 24 hours left or any expired profile.
 */
export function status(host: Host, udid: string, variants: readonly AppVariant[]): 0 | 2 {
  const now = host.now();
  let healthy = true;
  let found = 0;
  for (const variant of variants) {
    const signing = readSigningRecord(host, udid, variant);
    if (!signing) continue;
    found++;
    const expiresAt = new Date(signing.expiresAt);
    const state = profileState(expiresAt, now, signing.teamKind);
    if (state !== "valid") healthy = false;
    const advice =
      state === "valid"
        ? ""
        : `; re-sign: bun scripts/ios-device.ts install ${udid} --variant ${variant}`;
    host.out(
      `${variant} (${signing.bundleId}, ${signing.teamKind} team): profile ${describeExpiry(expiresAt, now)}${advice}`,
    );
  }
  if (found === 0) {
    host.out(`No install recorded for ${udid}; run: bun scripts/ios-device.ts install ${udid}`);
    return 2;
  }
  return healthy ? 0 : 2;
}

/** Physical devices; devicectl also lists simulators it has seen ("simulated"). */
function list(host: Host): void {
  const devices = listIosDevices(host).filter((device) => device.reality !== "simulated");
  if (devices.length === 0) {
    host.out("No physical iOS devices paired with this computer (xcrun devicectl list devices).");
    return;
  }
  for (const device of devices) {
    const connection = [device.connectionState, device.transportType, device.pairingState]
      .filter(Boolean)
      .join(", ");
    const developerMode = device.developerModeStatus
      ? `\tdeveloper mode ${device.developerModeStatus}`
      : "";
    host.out(
      `${device.name}\t${device.udid}\t${device.model}\t${device.osVersion}\t${connection}${developerMode}`,
    );
  }
}

export function main(argv: readonly string[], host: Host = defaultHost()): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { variant: { type: "string" }, configuration: { type: "string" } },
      allowPositionals: true,
    });
  } catch (error) {
    host.err(`${describeError(error)}\n${USAGE}`);
    return 1;
  }
  const [action, udid, ...extra] = parsed.positionals;
  if (action === "list" && udid === undefined) {
    try {
      list(host);
      return 0;
    } catch (error) {
      host.err(describeError(error));
      return 1;
    }
  }
  if (
    (action !== "install" && action !== "test" && action !== "status") ||
    !udid ||
    extra.length > 0
  ) {
    host.err(USAGE);
    return 1;
  }
  let variant: AppVariant | null = null;
  let device: IosDevice | null = null;
  try {
    variant = parsed.values.variant === undefined ? null : resolveAppVariant(parsed.values.variant);
    let code = 0;
    if (action === "status") {
      device = findIosDevice(listIosDevices(host), udid);
      const variants = variant ? [variant] : (Object.keys(VARIANTS) as AppVariant[]);
      code = status(host, device?.udid ?? udid, variants);
    } else {
      // The smoke needs a self-contained app (see test()); installs default
      // to the Metro-backed dev client.
      variant ??= action === "test" ? "preview" : "development";
      const configuration =
        parsed.values.configuration ??
        (action === "install" && variant === "development" ? "Debug" : "Release");
      if (configuration !== "Debug" && configuration !== "Release") {
        throw new Error(`--configuration must be Debug or Release; got ${configuration}.`);
      }
      const team = resolveIosTeam(host.env);
      if (!team) {
        throw new Error(
          "Set NOLI_IOS_TEAM_ID to your Apple team id (Xcode → Settings → Accounts → team); " +
            "NOLI_IOS_TEAM_KIND=personal for a free Apple ID.",
        );
      }
      device = findIosDevice(listIosDevices(host), udid);
      if (!device || device.reality === "simulated") {
        throw new Error(
          `No paired physical iOS device ${udid}; see: bun scripts/ios-device.ts list ` +
            "(simulators: bun scripts/native-client.ts ensure ios <udid>)",
        );
      }
      if (variant === "production" && team.kind === "personal") {
        host.err(
          "Warning: production uses a third App ID (codes.noli.mobile); a free Apple ID may " +
            "register at most 10 App IDs per 7 days.",
        );
      }
      const target = deviceTarget(host, device, variant, configuration, team);
      if (action === "install") install(host, target);
      else test(host, target);
    }
    appendRunLog(host, {
      script: SCRIPT,
      action,
      device: device?.udid ?? udid,
      model: device?.model ?? null,
      osVersion: device?.osVersion ?? null,
      variant,
      result: "ok",
    });
    return code;
  } catch (error) {
    host.err(describeError(error));
    appendRunLog(host, {
      script: SCRIPT,
      action,
      device: device?.udid ?? udid,
      model: device?.model ?? null,
      osVersion: device?.osVersion ?? null,
      variant,
      result: "failed",
      error: describeError(error),
    });
    return 1;
  }
}
