/** @jest-environment node */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fakeHost, ok, type Call, type FakeHost } from "./fake-host";
import {
  describeExpiry,
  main,
  parseDevicectlDevices,
  parseProvisioningProfile,
  plistTopLevelKeys,
  profileState,
  signingRecordPath,
} from "./ios-device";

const UDID = "00008130-001A2B3C4D5E801E";
const TEAM = "ABCDE12345";
const NOW = new Date("2026-10-15T12:00:00Z");
/** Xcode-managed profiles of a paid team run a year; a Personal Team's 7 days. */
const PAID_EXPIRY = "2027-10-15T11:00:00Z";
const PERSONAL_EXPIRY = "2026-10-22T11:00:00Z";
const PAID_ONLY = {
  "aps-environment": "development",
  "com.apple.security.application-groups": ["group.codes.noli.mobile.dev"],
};

// Captured from `xcrun devicectl list devices --json-output` (devicectl 642.16,
// Xcode 27.0) with no device paired.
const DEVICECTL_EMPTY = `{
  "info" : {
    "arguments" : [ "devicectl", "list", "devices", "--json-output", "/tmp/dc.json" ],
    "commandType" : "devicectl.list.devices",
    "environment" : { "TERM" : "dumb" },
    "jsonVersion" : 5,
    "outcome" : "success",
    "version" : "642.16"
  },
  "result" : {
    "devices" : [

    ]
  }
}`;

// Device entry synthesized from devicectl's documented JSON schema (field names
// as typed by appium/node-devicectl); no iPhone was connected when written.
const DEVICECTL_IPHONE = JSON.stringify({
  info: { commandType: "devicectl.list.devices", jsonVersion: 5, outcome: "success" },
  result: {
    devices: [
      {
        identifier: "9C1A3F2E-1111-2222-3333-444455556666",
        connectionProperties: {
          pairingState: "paired",
          transportType: "wired",
          tunnelState: "connected",
        },
        deviceProperties: {
          developerModeStatus: "enabled",
          name: "Sam's iPhone",
          osBuildUpdate: "23A341",
          osVersionNumber: "27.0",
        },
        hardwareProperties: {
          deviceType: "iPhone",
          marketingName: "iPhone 17 Pro",
          platform: "iOS",
          productType: "iPhone18,1",
          reality: "physical",
          udid: UDID,
        },
      },
    ],
  },
});

/** Shape of `security cms -D -i embedded.mobileprovision` output (synthesized, abridged). */
function profileXml(expires: string, uuid = "0F4E2C1A-9B8D-4E3F-A2B1-C0D9E8F7A6B5"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>AppIDName</key>
\t<string>XC codes noli mobile dev</string>
\t<key>CreationDate</key>
\t<date>2026-10-15T11:00:00Z</date>
\t<key>DeveloperCertificates</key>
\t<array>
\t\t<data>MIIFzDCCBLSgAwIBAgIQ</data>
\t</array>
\t<key>Entitlements</key>
\t<dict>
\t\t<key>application-identifier</key>
\t\t<string>${TEAM}.codes.noli.mobile.dev</string>
\t\t<key>com.apple.developer.team-identifier</key>
\t\t<string>${TEAM}</string>
\t\t<key>get-task-allow</key>
\t\t<true/>
\t</dict>
\t<key>ExpirationDate</key>
\t<date>${expires}</date>
\t<key>Name</key>
\t<string>iOS Team Provisioning Profile: codes.noli.mobile.dev &amp; co</string>
\t<key>ProvisionedDevices</key>
\t<array>
\t\t<string>${UDID}</string>
\t</array>
\t<key>TeamIdentifier</key>
\t<array>
\t\t<string>${TEAM}</string>
\t</array>
\t<key>TimeToLive</key>
\t<integer>7</integer>
\t<key>UUID</key>
\t<string>${uuid}</string>
</dict>
</plist>`;
}

function writeDevices(json: string) {
  return (call: Call) => {
    const file = call.args[call.args.indexOf("--json-output") + 1];
    if (!file) throw new Error("no --json-output");
    writeFileSync(file, json);
    return ok();
  };
}

/** `codesign -d --entitlements - --xml` output for these top-level entitlements. */
function entitlementsXml(entitlements: Record<string, unknown>): string {
  const value = (item: unknown): string =>
    Array.isArray(item)
      ? `<array>${item.map((entry) => `<string>${String(entry)}</string>`).join("")}</array>`
      : item === true
        ? "<true/>"
        : `<string>${String(item)}</string>`;
  const body = Object.entries(entitlements)
    .map(([key, item]) => `<key>${key}</key>${value(item)}`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${body}</dict></plist>`;
}

const BASE_ENTITLEMENTS = {
  "application-identifier": `${TEAM}.codes.noli.mobile.dev`,
  "com.apple.developer.team-identifier": TEAM,
  "get-task-allow": true,
  "keychain-access-groups": [`${TEAM}.*`],
};

function iosHost(
  options: {
    team?: boolean;
    kind?: "paid" | "personal";
    profileExpires?: string;
    /** The prebuild's <App>.entitlements. */
    declared?: Record<string, unknown>;
    /** What codesign reports the built app carries; defaults to the declared ones. */
    signed?: Record<string, unknown>;
  } = {},
): FakeHost {
  const kind = options.kind ?? "paid";
  const env: Record<string, string> = {};
  if (options.team !== false) env.NOLI_IOS_TEAM_ID = TEAM;
  if (options.kind) env.NOLI_IOS_TEAM_KIND = options.kind;
  const fake = fakeHost({ env, now: NOW });
  const declared = options.declared ?? {};
  fake.on("xcrun devicectl list devices", writeDevices(DEVICECTL_IPHONE));
  fake.on("git ls-files ios android", ok(""));
  fake.on("expo prebuild", ok());
  fake.on("pod install", ok());
  fake.on("xcodebuild", ok());
  fake.on(
    "security cms -D -i",
    ok(profileXml(options.profileExpires ?? (kind === "paid" ? PAID_EXPIRY : PERSONAL_EXPIRY))),
  );
  fake.on("plutil -convert json -o -", ok(JSON.stringify(declared)));
  fake.on(
    "codesign -d --entitlements - --xml",
    ok(entitlementsXml({ ...BASE_ENTITLEMENTS, ...(options.signed ?? declared) })),
  );
  fake.on("xcrun devicectl device install app", ok());
  fake.on("xcrun devicectl device process launch", ok());
  return fake;
}

function writeRecord(
  fake: FakeHost,
  variant: string,
  expiresAt: string,
  profileUuid: string,
  teamKind?: "paid" | "personal",
) {
  const file = signingRecordPath(fake.host, UDID, "development");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      udid: UDID,
      variant,
      bundleId: "codes.noli.mobile.dev",
      teamId: TEAM,
      // Omitted: a record written before team kinds, which was Personal Team.
      ...(teamKind ? { teamKind } : {}),
      profileUuid,
      profileName: "iOS Team Provisioning Profile: codes.noli.mobile.dev",
      expiresAt,
      recordedAt: "2026-10-08T12:00:00.000Z",
    }),
  );
}

function cachedProfile(fake: FakeHost, uuid: string): string {
  const dir = path.join(
    fake.host.home,
    "Library",
    "Developer",
    "Xcode",
    "UserData",
    "Provisioning Profiles",
  );
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${uuid}.mobileprovision`);
  writeFileSync(file, "profile");
  return file;
}

// Captured from devicectl 642.16 (Xcode 27.0), abridged: a simulator entry with
// both the new \`properties\` dictionary and the deprecated legacy fields.
const DEVICECTL_SIMULATOR = JSON.stringify({
  info: { commandType: "devicectl.list.devices", jsonVersion: 5, outcome: "success" },
  result: {
    devices: [
      {
        connectionProperties: {
          authenticationType: "implicit",
          pairingState: "paired",
          transportType: "sameMachine",
          tunnelState: "disconnected",
        },
        deviceProperties: { bootState: "shutdown", name: "iPhone 18 Pro", osVersionNumber: "27.0" },
        hardwareProperties: {
          deviceType: "iPhone",
          marketingName: "iPhone 18 Pro",
          platform: "iOS",
          productType: "iPhone19,2",
          reality: "simulated",
          udid: "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308",
        },
        identifier: "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308",
        properties: {
          connection: {
            authenticationType: "implicit",
            pairingState: "paired",
            state: "disconnected",
            transportType: "sameMachine",
          },
          hardware: {
            deviceType: "iPhone",
            marketingName: "iPhone 18 Pro",
            platform: "iOS",
            productType: "iPhone19,2",
            reality: "simulated",
            udid: "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308",
          },
          software: {
            osVersionNumber: { components: [27, 0, 0, 0, 0], stringValue: "27.0" },
          },
          state: { bootState: "shutdown", name: "iPhone 18 Pro", visibilityClass: "simulators" },
        },
      },
    ],
  },
});

/** Only the new \`properties\` dictionary, as devicectl will print once legacy fields go. */
const DEVICECTL_PROPERTIES_ONLY = JSON.stringify({
  info: { outcome: "success" },
  result: {
    devices: [
      {
        identifier: "9C1A3F2E-1111-2222-3333-444455556666",
        properties: {
          connection: { pairingState: "paired", state: "connected", transportType: "wired" },
          hardware: {
            marketingName: "iPhone 17 Pro",
            platform: "iOS",
            reality: "physical",
            udid: UDID,
          },
          software: { osVersionNumber: { stringValue: "27.0.1" } },
          state: { name: "Sam's iPhone" },
        },
      },
    ],
  },
});

describe("parseDevicectlDevices", () => {
  it("reads the captured simulator entry", () => {
    expect(parseDevicectlDevices(DEVICECTL_SIMULATOR)).toEqual([
      {
        identifier: "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308",
        udid: "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308",
        name: "iPhone 18 Pro",
        model: "iPhone 18 Pro",
        osVersion: "iOS 27.0",
        reality: "simulated",
        connectionState: "disconnected",
        pairingState: "paired",
        transportType: "sameMachine",
        developerModeStatus: null,
      },
    ]);
  });

  it("reads devices that only carry the properties dictionary", () => {
    expect(parseDevicectlDevices(DEVICECTL_PROPERTIES_ONLY)).toEqual([
      expect.objectContaining({
        udid: UDID,
        name: "Sam's iPhone",
        model: "iPhone 17 Pro",
        osVersion: "iOS 27.0.1",
        reality: "physical",
        connectionState: "connected",
      }),
    ]);
  });

  it("reads the captured empty listing", () => {
    expect(parseDevicectlDevices(DEVICECTL_EMPTY)).toEqual([]);
  });

  it("reads name, UDID, model, OS version and connection state", () => {
    expect(parseDevicectlDevices(DEVICECTL_IPHONE)).toEqual([
      {
        identifier: "9C1A3F2E-1111-2222-3333-444455556666",
        udid: UDID,
        name: "Sam's iPhone",
        model: "iPhone 17 Pro",
        osVersion: "iOS 27.0",
        reality: "physical",
        connectionState: "connected",
        pairingState: "paired",
        transportType: "wired",
        developerModeStatus: "enabled",
      },
    ]);
  });

  it("rejects a failed devicectl run", () => {
    const failed = JSON.stringify({ info: { outcome: "failed" }, error: { code: 1 } });
    expect(() => parseDevicectlDevices(failed)).toThrow(/did not succeed/);
  });
});

describe("provisioning profile expiry", () => {
  it("parses the top-level profile keys, not entitlements", () => {
    expect(parseProvisioningProfile(profileXml("2026-10-22T11:00:00Z"))).toEqual({
      uuid: "0F4E2C1A-9B8D-4E3F-A2B1-C0D9E8F7A6B5",
      name: "iOS Team Provisioning Profile: codes.noli.mobile.dev & co",
      teamId: TEAM,
      createdAt: new Date("2026-10-15T11:00:00Z"),
      expiresAt: new Date("2026-10-22T11:00:00Z"),
    });
    expect(() => parseProvisioningProfile("<plist><dict></dict></plist>")).toThrow(
      /no ExpirationDate/,
    );
  });

  it("classifies a Personal Team profile as expired, within 24 hours or fine", () => {
    const at = (iso: string) => profileState(new Date(iso), NOW, "personal");
    expect(at("2026-10-15T12:00:00Z")).toBe("expired");
    expect(at("2026-10-14T12:00:00Z")).toBe("expired");
    expect(at("2026-10-15T12:00:01Z")).toBe("expiring");
    expect(at("2026-10-16T11:59:59Z")).toBe("expiring");
    expect(at("2026-10-16T12:00:00Z")).toBe("valid");
    expect(at("2026-10-22T12:00:00Z")).toBe("valid");
  });

  it("has no 24-hour re-sign window for a paid team's profile", () => {
    const at = (iso: string) => profileState(new Date(iso), NOW, "paid");
    expect(at("2026-10-15T12:00:00Z")).toBe("expired");
    expect(at("2026-10-15T12:00:01Z")).toBe("valid");
    expect(at(PAID_EXPIRY)).toBe("valid");
  });

  it("lists only the top-level keys of signed entitlements", () => {
    const xml = entitlementsXml(BASE_ENTITLEMENTS).replace(
      "</dict></plist>",
      "<key>nested</key><dict><key>inner</key><true/></dict><key>empty</key><dict/><key>last</key><false/></dict></plist>",
    );
    expect(plistTopLevelKeys(xml)).toEqual([
      ...Object.keys(BASE_ENTITLEMENTS),
      "nested",
      "empty",
      "last",
    ]);
    expect(plistTopLevelKeys("<plist><dict/></plist>")).toEqual([]);
  });

  it("prints the date and days left", () => {
    expect(describeExpiry(new Date("2026-10-22T00:00:00Z"), NOW)).toBe(
      "expires 2026-10-22T00:00:00.000Z (6.5 days left)",
    );
    expect(describeExpiry(new Date("2026-10-14T00:00:00Z"), NOW)).toBe(
      "expired 2026-10-14T00:00:00.000Z (1.5 days ago)",
    );
  });
});

describe("main", () => {
  it("list prints name, UDID, model, OS and connection state", () => {
    const fake = iosHost();
    expect(main(["list"], fake.host)).toBe(0);
    expect(fake.out).toEqual([
      `Sam's iPhone\t${UDID}\tiPhone 17 Pro\tiOS 27.0\tconnected, wired, paired\tdeveloper mode enabled`,
    ]);
  });

  it("list reports when no physical device is paired, omitting simulators", () => {
    for (const json of [DEVICECTL_EMPTY, DEVICECTL_SIMULATOR]) {
      const fake = fakeHost();
      fake.on("xcrun devicectl list devices", writeDevices(json));
      expect(main(["list"], fake.host)).toBe(0);
      expect(fake.out).toEqual([
        "No physical iOS devices paired with this computer (xcrun devicectl list devices).",
      ]);
    }
  });

  it("install refuses a simulator UDID", () => {
    const fake = iosHost();
    fake.on("xcrun devicectl list devices", writeDevices(DEVICECTL_SIMULATOR));
    expect(main(["install", "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308"], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/No paired physical iOS device/);
    expect(fake.calls.some((call) => call.line.startsWith("expo prebuild"))).toBe(false);
  });

  it("install requires NOLI_IOS_TEAM_ID before building", () => {
    const fake = iosHost({ team: false });
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/NOLI_IOS_TEAM_ID/);
    expect(fake.calls.some((call) => call.line.startsWith("xcodebuild"))).toBe(false);
  });

  it("install builds with the paid team, checks entitlements, installs, launches and records the expiry", () => {
    const fake = iosHost({ declared: PAID_ONLY });
    expect(main(["install", UDID], fake.host)).toBe(0);
    const xcodebuild = fake.calls.find((call) => call.line.startsWith("xcodebuild"));
    expect(xcodebuild?.args).toEqual(
      expect.arrayContaining([
        "-configuration",
        "Debug",
        `id=${UDID}`,
        "-allowProvisioningUpdates",
        `DEVELOPMENT_TEAM=${TEAM}`,
        "build",
      ]),
    );
    const prebuildEnv = fake.calls.find((call) => call.line.startsWith("expo prebuild"))?.options
      .env;
    expect(prebuildEnv).toMatchObject({
      APP_VARIANT: "development",
      NOLI_IOS_TEAM_ID: TEAM,
      NOLI_IOS_TEAM_KIND: "paid",
    });
    expect(fake.out).toContain(
      'Provisioning profile "iOS Team Provisioning Profile: codes.noli.mobile.dev & co" ' +
        "expires 2027-10-15T11:00:00.000Z (365.0 days left).",
    );
    expect(fake.out).toContain(
      "Signed entitlements: application-identifier, com.apple.developer.team-identifier, " +
        "get-task-allow, keychain-access-groups, aps-environment, " +
        "com.apple.security.application-groups.",
    );
    const record = JSON.parse(
      readFileSync(signingRecordPath(fake.host, UDID, "development"), "utf8"),
    ) as Record<string, unknown>;
    expect(record).toMatchObject({
      expiresAt: "2027-10-15T11:00:00.000Z",
      profileUuid: "0F4E2C1A-9B8D-4E3F-A2B1-C0D9E8F7A6B5",
      bundleId: "codes.noli.mobile.dev",
      teamId: TEAM,
      teamKind: "paid",
    });
    const log = readFileSync(
      path.join(fake.host.home, ".cache", "noli-mobile", "device-runs.jsonl"),
      "utf8",
    );
    expect(JSON.parse(log)).toEqual({
      timestamp: NOW.toISOString(),
      script: "ios-device",
      action: "install",
      device: UDID,
      model: "iPhone 17 Pro",
      osVersion: "iOS 27.0",
      variant: "development",
      result: "ok",
    });
  });

  it("refuses a paid build that lost a declared entitlement, before installing it", () => {
    const fake = iosHost({
      declared: PAID_ONLY,
      signed: { "aps-environment": "development" },
    });
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(
      /lacks entitlements the build declared: com\.apple\.security\.application-groups/,
    );
    expect(fake.calls.some((call) => call.line.includes("device install app"))).toBe(false);
    expect(existsSync(signingRecordPath(fake.host, UDID, "development"))).toBe(false);
  });

  it("refuses a Personal Team build that carries a paid-only entitlement", () => {
    const fake = iosHost({ kind: "personal", signed: PAID_ONLY });
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(
      /Personal Team build carries paid-only entitlements: aps-environment, com\.apple\.security\.application-groups/,
    );
    expect(fake.calls.some((call) => call.line.includes("device install app"))).toBe(false);
  });

  it("installs a Personal Team build without the paid-only entitlements", () => {
    const fake = iosHost({ kind: "personal", declared: { "keychain-access-groups": ["x"] } });
    expect(main(["install", UDID], fake.host)).toBe(0);
    const prebuildEnv = fake.calls.find((call) => call.line.startsWith("expo prebuild"))?.options
      .env;
    expect(prebuildEnv).toMatchObject({ NOLI_IOS_TEAM_KIND: "personal" });
    expect(fake.out).toContain(
      'Provisioning profile "iOS Team Provisioning Profile: codes.noli.mobile.dev & co" ' +
        "expires 2026-10-22T11:00:00.000Z (7.0 days left).",
    );
  });

  it("refuses a paid build that Xcode signed with a 7-day Personal Team profile", () => {
    const fake = iosHost({ profileExpires: PERSONAL_EXPIRY });
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/lasts 7\.0 days.*NOLI_IOS_TEAM_KIND=personal/);
    expect(fake.calls.some((call) => call.line.includes("device install app"))).toBe(false);
  });

  it("refuses an app signed by a different team", () => {
    const fake = iosHost();
    fake.on("security cms -D -i", ok(profileXml(PAID_EXPIRY).replaceAll(TEAM, "ZZZZZ99999")));
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(
      /signed the app with team ZZZZZ99999, not NOLI_IOS_TEAM_ID ABCDE12345/,
    );
    expect(fake.calls.some((call) => call.line.includes("device install app"))).toBe(false);
  });

  it("rejects an unknown team kind before building", () => {
    const fake = iosHost();
    const host = { ...fake.host, env: { ...fake.host.env, NOLI_IOS_TEAM_KIND: "free" } };
    expect(main(["install", UDID], host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/NOLI_IOS_TEAM_KIND must be paid or personal/);
    expect(fake.calls.some((call) => call.line.startsWith("expo prebuild"))).toBe(false);
  });

  it("preview defaults to Release; only a Personal Team warns about production's App ID", () => {
    const fake = iosHost();
    expect(main(["install", UDID, "--variant", "preview"], fake.host)).toBe(0);
    expect(main(["install", UDID, "--variant", "production"], fake.host)).toBe(0);
    expect(fake.err.join("\n")).not.toMatch(/third App ID/);
    const builds = fake.calls.filter((call) => call.line.startsWith("xcodebuild"));
    expect(builds.map((call) => call.args[call.args.indexOf("-scheme") + 1])).toEqual([
      "NoliPreview",
      "Noli",
    ]);
    expect(builds.every((call) => call.args.includes("Release"))).toBe(true);
    const personal = iosHost({ kind: "personal" });
    expect(main(["install", UDID, "--variant", "production"], personal.host)).toBe(0);
    expect(personal.err.join("\n")).toMatch(/third App ID.*10 App IDs per 7 days/);
  });

  it("re-signs a Personal Team build when the recorded profile expires within 24 hours", () => {
    const fake = iosHost({ kind: "personal" });
    const uuid = "11111111-2222-3333-4444-555555555555";
    writeRecord(fake, "development", "2026-10-16T02:00:00.000Z", uuid, "personal");
    const cached = cachedProfile(fake, uuid);
    expect(main(["install", UDID], fake.host)).toBe(0);
    expect(existsSync(cached)).toBe(false);
    expect(fake.out.join("\n")).toMatch(/expires within 24 hours; re-signing/);
  });

  it("re-signs a Personal Team build when the recorded profile has expired", () => {
    const fake = iosHost({ kind: "personal" });
    const uuid = "11111111-2222-3333-4444-555555555555";
    writeRecord(fake, "development", "2026-10-14T02:00:00.000Z", uuid, "personal");
    const cached = cachedProfile(fake, uuid);
    expect(main(["install", UDID], fake.host)).toBe(0);
    expect(existsSync(cached)).toBe(false);
    expect(fake.out.join("\n")).toMatch(/has expired; re-signing/);
  });

  it("keeps a Personal Team profile with more than 24 hours left", () => {
    const fake = iosHost({ kind: "personal" });
    const uuid = "11111111-2222-3333-4444-555555555555";
    writeRecord(fake, "development", "2026-10-20T12:00:00.000Z", uuid, "personal");
    const cached = cachedProfile(fake, uuid);
    expect(main(["install", UDID], fake.host)).toBe(0);
    expect(existsSync(cached)).toBe(true);
    expect(fake.out.join("\n")).not.toMatch(/re-signing/);
  });

  it("never removes Xcode's cached profile for a paid build", () => {
    const fake = iosHost();
    const uuid = "11111111-2222-3333-4444-555555555555";
    writeRecord(fake, "development", "2026-10-16T02:00:00.000Z", uuid, "paid");
    const cached = cachedProfile(fake, uuid);
    expect(main(["install", UDID], fake.host)).toBe(0);
    expect(existsSync(cached)).toBe(true);
    expect(fake.out.join("\n")).not.toMatch(/re-signing/);
    expect(fake.out).toContain(
      "Recorded profile expires 2026-10-16T02:00:00.000Z (0.6 days left).",
    );
  });

  it("fails when Xcode still embeds an expired profile", () => {
    const fake = iosHost({ profileExpires: "2026-10-15T11:00:00Z" });
    expect(main(["install", UDID], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/expired profile/);
    expect(fake.calls.some((call) => call.line.includes("device install app"))).toBe(false);
  });

  it("status exits 0 for a valid profile and 2 when re-signing is due or nothing is recorded", () => {
    const fake = iosHost();
    expect(main(["status", UDID], fake.host)).toBe(2);
    expect(fake.out.at(-1)).toMatch(/No install recorded/);
    // A record from before team kinds is a Personal Team one.
    writeRecord(fake, "development", "2026-10-20T12:00:00.000Z", "x");
    expect(main(["status", UDID], fake.host)).toBe(0);
    expect(fake.out.at(-1)).toBe(
      "development (codes.noli.mobile.dev, personal team): profile expires 2026-10-20T12:00:00.000Z (5.0 days left)",
    );
    writeRecord(fake, "development", "2026-10-16T06:00:00.000Z", "x");
    expect(main(["status", UDID, "--variant", "development"], fake.host)).toBe(2);
    expect(fake.out.at(-1)).toMatch(
      /0\.8 days left\); re-sign: bun scripts\/ios-device\.ts install/,
    );
    // A paid profile is fine until it expires.
    writeRecord(fake, "development", "2026-10-16T06:00:00.000Z", "x", "paid");
    expect(main(["status", UDID, "--variant", "development"], fake.host)).toBe(0);
    expect(fake.out.at(-1)).toBe(
      "development (codes.noli.mobile.dev, paid team): profile expires 2026-10-16T06:00:00.000Z (0.8 days left)",
    );
    writeRecord(fake, "development", "2026-10-15T06:00:00.000Z", "x", "paid");
    expect(main(["status", UDID, "--variant", "development"], fake.host)).toBe(2);
  });

  /** xcodebuild that writes the product for build-for-testing, with or without the JS bundle. */
  function buildsApp(fake: FakeHost, options: { embedsBundle: boolean }) {
    fake.on("xcodebuild", (call) => {
      if (call.args.includes("build-for-testing")) {
        const at = (flag: string) => call.args[call.args.indexOf(flag) + 1]!;
        const app = path.join(
          at("-derivedDataPath"),
          "Build",
          "Products",
          `${at("-configuration")}-iphoneos`,
          // The app target is named like the workspace (NoliPreview.xcworkspace → NoliPreview.app).
          `${path.basename(at("-workspace"), ".xcworkspace")}.app`,
        );
        mkdirSync(app, { recursive: true });
        if (options.embedsBundle) writeFileSync(path.join(app, "main.jsbundle"), "bundle");
      }
      return ok();
    });
  }

  it("test smokes a self-contained Release app and records its profile", () => {
    const fake = iosHost();
    buildsApp(fake, { embedsBundle: true });
    expect(main(["test", UDID], fake.host)).toBe(0);
    const builds = fake.calls.filter((call) => call.line.startsWith("xcodebuild"));
    expect(builds.map((call) => call.args.at(-1))).toEqual([
      "build-for-testing",
      "test-without-building",
    ]);
    for (const call of builds) {
      expect(call.args).toEqual(
        expect.arrayContaining([
          "-scheme",
          "NoliUITests",
          "-configuration",
          "Release",
          `id=${UDID}`,
          `DEVELOPMENT_TEAM=${TEAM}`,
        ]),
      );
    }
    expect(existsSync(signingRecordPath(fake.host, UDID, "preview"))).toBe(true);
  });

  it("test does not run the smoke on an app without an embedded bundle", () => {
    // What a dev-client build looks like: it would open the dev launcher, not Home.
    const fake = iosHost();
    buildsApp(fake, { embedsBundle: false });
    expect(main(["test", UDID, "--variant", "development"], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/embeds no main\.jsbundle/);
    expect(fake.calls.some((call) => call.args.includes("test-without-building"))).toBe(false);
  });

  it("test refuses a Debug dev client before building", () => {
    const fake = iosHost();
    expect(main(["test", UDID, "--configuration", "Debug"], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/Release build with an embedded bundle/);
    expect(fake.calls.some((call) => call.line.startsWith("xcodebuild"))).toBe(false);
  });

  it("rejects an unknown variant or configuration", () => {
    const fake = iosHost();
    expect(main(["install", UDID, "--variant", "staging"], fake.host)).toBe(1);
    expect(main(["install", UDID, "--configuration", "Profile"], fake.host)).toBe(1);
    expect(fake.calls.some((call) => call.line.startsWith("xcodebuild"))).toBe(false);
  });
});
