/** @jest-environment node */
import { writeFileSync } from "node:fs";
import { fail, fakeAndroidHome, fakeHost, ok, type Call, type FakeHost } from "./fake-host";
import {
  baseApkPath,
  classify,
  javaMajorVersion,
  main,
  parseSimulators,
  type Report,
} from "./native-client";
import { PROJECT_ROOT } from "./process";

const SIM = "F16ABEBD-2BDB-460B-ACD5-3D06D6C98308";
const SERIAL = "emulator-5554";
const OLD = "aee972a722f66b11ebfa2bc85af12c960b1b72e8";
const NEW = "f9b440e72b02ef3a80b4c804c533060b7e3c269e";

// Abridged capture of `xcrun simctl list devices --json` (Xcode 27.0).
function simulators(state: string): string {
  return JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
        {
          udid: SIM,
          isAvailable: true,
          deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro",
          state,
          name: "iPhone 18 Pro",
        },
      ],
    },
  });
}

// `simctl listapps` prints an old-style (OpenStep) plist keyed by bundle id
// (synthesized: no simulator was booted when this was written).
const LISTAPPS_WITH_DEV = `{
    "codes.noli.mobile.dev" =     {
        ApplicationType = User;
        CFBundleIdentifier = "codes.noli.mobile.dev";
        CFBundleName = NoliDev;
    };
    "com.apple.mobilesafari" =     {
        ApplicationType = System;
        CFBundleIdentifier = "com.apple.mobilesafari";
    };
}`;
const LISTAPPS_WITHOUT_DEV = `{
    "codes.noli.mobile.dev.uitests.xctrunner" =     {
        CFBundleIdentifier = "codes.noli.mobile.dev.uitests.xctrunner";
    };
}`;

/** aapt2 xmltree for an APK embedding `hash` (format captured from aapt2 2.20). */
function xmltree(hash: string): string {
  return `N: android=http://schemas.android.com/apk/res/android (line=1)
  E: manifest (line=1)
    A: package="codes.noli.mobile.dev" (Raw: "codes.noli.mobile.dev")
      E: application (line=2)
          E: meta-data (line=3)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="NOLI_NATIVE_FINGERPRINT" (Raw: "NOLI_NATIVE_FINGERPRINT")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)="${hash}" (Raw: "${hash}")
`;
}

/** Mutable world: what the fingerprint computes to and what the device has installed. */
interface World {
  fingerprints: string[];
  installed: string | null;
  afterBuild: string | null;
}

function fingerprintResponder(world: World) {
  return () => {
    const next = world.fingerprints.length > 1 ? world.fingerprints.shift() : world.fingerprints[0];
    return ok(`NOLI_NATIVE_FINGERPRINT=${next}\n`);
  };
}

function iosWorld(world: World, state = "Booted"): FakeHost {
  const fake = fakeHost();
  fake.on("node -e", fingerprintResponder(world));
  fake.on("xcrun simctl list devices --json", ok(simulators(state)));
  fake.on("xcrun simctl listapps", () =>
    ok(world.installed === null ? LISTAPPS_WITHOUT_DEV : LISTAPPS_WITH_DEV),
  );
  fake.on(
    `xcrun simctl get_app_container ${SIM} codes.noli.mobile.dev app`,
    ok("/Users/x/Library/Developer/CoreSimulator/Devices/S/data/Containers/Bundle/A/NoliDev.app\n"),
  );
  fake.on("plutil -extract NOLI_NATIVE_FINGERPRINT raw", () =>
    world.installed === ""
      ? fail(
          "/x/Info.plist: Could not extract value, error: No value at that key path or invalid key path: NOLI_NATIVE_FINGERPRINT",
        )
      : ok(`${world.installed}\n`),
  );
  fake.on("git ls-files ios android", ok(""));
  fake.on("expo prebuild", ok());
  fake.on("pod install", ok());
  fake.on("xcodebuild", ok());
  fake.on(`xcrun simctl install ${SIM}`, () => {
    world.installed = world.afterBuild;
    return ok();
  });
  return fake;
}

function androidWorld(world: World, javaVersion = '"21.0.12.1" 2026-08-18'): FakeHost {
  const fake = fakeHost({ env: { ANDROID_HOME: fakeAndroidHome(["36.0.0"]) } });
  fake.on("node -e", fingerprintResponder(world));
  fake.on(`adb -s ${SERIAL} get-state`, ok("device\n"));
  fake.on(`adb -s ${SERIAL} shell pm list packages codes.noli.mobile.dev`, () =>
    ok(world.installed === null ? "" : "package:codes.noli.mobile.dev\n"),
  );
  fake.on(
    `adb -s ${SERIAL} shell pm path codes.noli.mobile.dev`,
    ok("package:/data/app/~~a1==/codes.noli.mobile.dev-b2==/base.apk\n"),
  );
  fake.on(
    `adb -s ${SERIAL} pull /data/app/~~a1==/codes.noli.mobile.dev-b2==/base.apk`,
    ok("1 file pulled"),
  );
  fake.on("aapt2 dump xmltree", () => ok(xmltree(world.installed ?? "")));
  fake.on("aapt2 dump badging", ok("package: name='codes.noli.mobile.dev' versionCode='1'\n"));
  fake.on(
    "java -version",
    fail(`openjdk version ${javaVersion}\nOpenJDK Runtime Environment\n`, 0),
  );
  fake.on("git ls-files ios android", ok(""));
  fake.on("expo prebuild", ok());
  fake.on("gradlew assembleDebug", ok());
  fake.on(`adb -s ${SERIAL} install -r`, () => {
    world.installed = world.afterBuild;
    return ok("Performing Streamed Install\nSuccess\n");
  });
  return fake;
}

function report(fake: FakeHost): Report {
  return JSON.parse(fake.out.at(-1) ?? "null") as Report;
}

function built(fake: FakeHost): boolean {
  return fake.calls.some((call) => call.line.startsWith("expo prebuild"));
}

describe("pure helpers", () => {
  it("classifies missing, stale and compatible", () => {
    expect(classify(NEW, { present: false, fingerprint: null })).toBe("missing");
    expect(classify(NEW, { present: true, fingerprint: null })).toBe("stale");
    expect(classify(NEW, { present: true, fingerprint: OLD })).toBe("stale");
    expect(classify(NEW, { present: true, fingerprint: NEW })).toBe("compatible");
  });

  it("reads java -version majors", () => {
    expect(javaMajorVersion('openjdk version "21.0.12.1" 2026-08-18')).toBe(21);
    expect(javaMajorVersion('openjdk version "27" 2026-09-15')).toBe(27);
    expect(javaMajorVersion('java version "1.8.0_311"')).toBe(8);
    expect(javaMajorVersion("command not found")).toBeNull();
  });

  it("picks base.apk from pm path", () => {
    expect(
      baseApkPath("package:/data/app/x/split_config.arm64_v8a.apk\npackage:/data/app/x/base.apk\n"),
    ).toBe("/data/app/x/base.apk");
    expect(baseApkPath("")).toBeNull();
  });

  it("parses simulators", () => {
    expect(parseSimulators(simulators("Booted"))).toEqual([
      expect.objectContaining({ udid: SIM, state: "Booted", name: "iPhone 18 Pro" }),
    ]);
  });
});

describe("check", () => {
  it("exits 0 when the simulator's Info.plist fingerprint matches", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: NEW, afterBuild: null });
    expect(main(["check", "ios", SIM], fake.host)).toBe(0);
    expect(report(fake)).toEqual({
      status: "compatible",
      platform: "ios",
      device: SIM,
      expected: NEW,
      installed: NEW,
      next: "Start Metro: bun run start",
    });
  });

  it("computes the fingerprint like the prebuild plugin: development, no Personal Team", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: NEW, afterBuild: null });
    const withTeam = {
      ...fake.host,
      env: { NOLI_IOS_TEAM_ID: "ABCDE12345", APP_VARIANT: "preview" },
    };
    main(["check", "ios", SIM], withTeam);
    const node = fake.calls.find((call) => call.line.startsWith("node -e")) as Call;
    expect(node.args.at(-1)).toBe("ios");
    expect(node.options.cwd).toBe(PROJECT_ROOT);
    expect(node.options.env?.APP_VARIANT).toBe("development");
    expect(node.options.env?.NOLI_IOS_TEAM_ID).toBeUndefined();
  });

  it("exits 2 when stale, when the key is absent and when not installed", () => {
    const stale = iosWorld({ fingerprints: [NEW], installed: OLD, afterBuild: null });
    expect(main(["check", "ios", SIM], stale.host)).toBe(2);
    expect(report(stale)).toMatchObject({
      status: "stale",
      expected: NEW,
      installed: OLD,
      next: `bun scripts/native-client.ts ensure ios ${SIM}`,
    });
    const noKey = iosWorld({ fingerprints: [NEW], installed: "", afterBuild: null });
    expect(main(["check", "ios", SIM], noKey.host)).toBe(2);
    expect(report(noKey)).toMatchObject({ status: "stale", installed: null });
    const missing = iosWorld({ fingerprints: [NEW], installed: null, afterBuild: null });
    expect(main(["check", "ios", SIM], missing.host)).toBe(2);
    expect(report(missing)).toMatchObject({ status: "missing", installed: null });
  });

  it("exits 1 for a shut-down simulator", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: NEW, afterBuild: null }, "Shutdown");
    expect(main(["check", "ios", SIM], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/xcrun simctl boot/);
  });

  it("exits 1 for a physical iPhone and points at ios-device.ts", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: NEW, afterBuild: null });
    fake.on("xcrun devicectl list devices", (call) => {
      const file = call.args[call.args.indexOf("--json-output") + 1] as string;
      writeFileSync(
        file,
        JSON.stringify({
          info: { outcome: "success" },
          result: {
            devices: [
              {
                identifier: "C",
                hardwareProperties: { udid: "00008130-0001", reality: "physical" },
              },
            ],
          },
        }),
      );
      return ok();
    });
    expect(main(["check", "ios", "00008130-0001"], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/physical iPhone.*ios-device\.ts install 00008130-0001/s);
    expect(fake.out).toEqual([]);
  });

  it("reads the Android meta-data from the pulled base APK", () => {
    const fake = androidWorld({ fingerprints: [NEW], installed: OLD, afterBuild: null });
    expect(main(["check", "android", SERIAL], fake.host)).toBe(2);
    expect(report(fake)).toMatchObject({ status: "stale", expected: NEW, installed: OLD });
    const pulled = fake.calls.find((call) => call.line.includes(" pull "));
    const xml = fake.calls.find((call) => call.line.startsWith("aapt2 dump xmltree"));
    expect(xml?.args).toEqual([
      "dump",
      "xmltree",
      "--file",
      "AndroidManifest.xml",
      pulled?.args.at(-1),
    ]);
  });

  it("exits 1 when the adb device is not connected", () => {
    const fake = androidWorld({ fingerprints: [NEW], installed: NEW, afterBuild: null });
    fake.on(`adb -s ${SERIAL} get-state`, fail(`error: device '${SERIAL}' not found`));
    expect(main(["check", "android", SERIAL], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/not connected/);
  });

  it("rejects bad arguments", () => {
    const fake = fakeHost();
    expect(main(["check", "web", "x"], fake.host)).toBe(1);
    expect(main(["verify", "ios", "x"], fake.host)).toBe(1);
    expect(main(["check", "ios"], fake.host)).toBe(1);
    expect(fake.calls).toEqual([]);
  });
});

describe("ensure", () => {
  it("does nothing when compatible", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: NEW, afterBuild: NEW });
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(0);
    expect(report(fake)).toMatchObject({ status: "compatible", rebuilt: false });
    expect(built(fake)).toBe(false);
  });

  it("rebuilds a stale simulator client and verifies the installed fingerprint", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: OLD, afterBuild: NEW });
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(0);
    expect(report(fake)).toEqual({
      status: "compatible",
      platform: "ios",
      device: SIM,
      expected: NEW,
      installed: NEW,
      rebuilt: true,
      next: "Start Metro: bun run start",
    });
    const prebuild = fake.calls.find((call) => call.line.startsWith("expo prebuild")) as Call;
    expect(prebuild.args).toEqual(["prebuild", "--clean", "--platform", "ios", "--no-install"]);
    expect(prebuild.options.env?.APP_VARIANT).toBe("development");
    const xcodebuild = fake.calls.find((call) => call.line.startsWith("xcodebuild")) as Call;
    expect(xcodebuild.args).toEqual(
      expect.arrayContaining([
        "-scheme",
        "NoliDev",
        "-sdk",
        "iphonesimulator",
        `id=${SIM}`,
        "Debug",
      ]),
    );
    expect(
      fake.calls.some((call) =>
        /simctl install .*Debug-iphonesimulator\/NoliDev\.app$/.test(call.line),
      ),
    ).toBe(true);
  });

  it("installs a missing client", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: null, afterBuild: NEW });
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(0);
    expect(built(fake)).toBe(true);
  });

  it("fails when the installed build does not report the expected fingerprint", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: OLD, afterBuild: OLD });
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(
      new RegExp(`reports NOLI_NATIVE_FINGERPRINT=${OLD}, expected ${NEW}`),
    );
  });

  it("fails when native inputs change during the build", () => {
    const fake = iosWorld({ fingerprints: [NEW, OLD], installed: OLD, afterBuild: NEW });
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/Native inputs changed during the build/);
  });

  it("refuses to prebuild over tracked native files", () => {
    const fake = iosWorld({ fingerprints: [NEW], installed: OLD, afterBuild: NEW });
    fake.on("git ls-files ios android", ok("ios/Podfile\n"));
    expect(main(["ensure", "ios", SIM], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/ios\/Podfile/);
    expect(built(fake)).toBe(false);
  });

  it("rebuilds a stale Android client with Gradle and adb install -r", () => {
    const fake = androidWorld({ fingerprints: [NEW], installed: OLD, afterBuild: NEW });
    expect(main(["ensure", "android", SERIAL], fake.host)).toBe(0);
    expect(report(fake)).toMatchObject({ status: "compatible", installed: NEW, rebuilt: true });
    const gradle = fake.calls.find((call) => call.line.startsWith("gradlew")) as Call;
    expect(gradle.program).toBe(`${PROJECT_ROOT}/android/gradlew`);
    expect(
      fake.calls.some((call) =>
        call.line.endsWith(
          `install -r ${PROJECT_ROOT}/android/app/build/outputs/apk/debug/app-debug.apk`,
        ),
      ),
    ).toBe(true);
  });

  it("requires JDK 21 when JAVA_HOME is unset", () => {
    const fake = androidWorld(
      { fingerprints: [NEW], installed: OLD, afterBuild: NEW },
      '"27" 2026-09-15',
    );
    expect(main(["ensure", "android", SERIAL], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/JDK 21.*JAVA_HOME unset\) is JDK 27/s);
    expect(built(fake)).toBe(false);
  });

  it("does not uninstall an incompatibly signed client", () => {
    const fake = androidWorld({ fingerprints: [NEW], installed: OLD, afterBuild: NEW });
    fake.on(
      `adb -s ${SERIAL} install -r`,
      fail(
        "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package signatures do not match]",
      ),
    );
    expect(main(["ensure", "android", SERIAL], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/mesh identity/);
    expect(fake.calls.some((call) => call.args.includes("uninstall"))).toBe(false);
  });
});
