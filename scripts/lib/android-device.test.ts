/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  aapt2Path,
  installApk,
  main,
  parseAdbDevices,
  parseApplicationMetaData,
  parseBadgingPackage,
  UpdateIncompatibleError,
} from "./android-device";
import { fail, fakeAndroidHome, fakeHost, ok } from "./fake-host";
import { CommandError } from "./process";

// Captured with aapt2 2.20 (build-tools 36.0.0) from an APK linked from a
// manifest shaped like the generated one (`aapt2 link --manifest ... -I android-36/android.jar`).
const NOLI_XMLTREE = `N: android=http://schemas.android.com/apk/res/android (line=1)
  E: manifest (line=1)
    A: http://schemas.android.com/apk/res/android:compileSdkVersion(0x01010572)=36
    A: http://schemas.android.com/apk/res/android:compileSdkVersionCodename(0x01010573)="16" (Raw: "16")
    A: package="codes.noli.mobile.dev" (Raw: "codes.noli.mobile.dev")
    A: platformBuildVersionCode=36
    A: platformBuildVersionName=16
      E: application (line=2)
        A: http://schemas.android.com/apk/res/android:label(0x01010001)="Noli Dev" (Raw: "Noli Dev")
          E: meta-data (line=3)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="NOLI_NATIVE_FINGERPRINT" (Raw: "NOLI_NATIVE_FINGERPRINT")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)="9b8eecc078cc6a85387848f94bd52f15b13bdc07" (Raw: "9b8eecc078cc6a85387848f94bd52f15b13bdc07")
          E: meta-data (line=4)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.ENABLED" (Raw: "expo.modules.updates.ENABLED")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)=false
          E: activity (line=5)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)=".MainActivity" (Raw: ".MainActivity")
            A: http://schemas.android.com/apk/res/android:exported(0x01010010)=true
              E: intent-filter (line=6)
                  E: action (line=7)
                    A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN" (Raw: "android.intent.action.MAIN")
                  E: category (line=8)
                    A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.category.LAUNCHER" (Raw: "android.intent.category.LAUNCHER")
              E: meta-data (line=10)
                A: http://schemas.android.com/apk/res/android:name(0x01010003)="NOLI_NATIVE_FINGERPRINT" (Raw: "NOLI_NATIVE_FINGERPRINT")
                A: http://schemas.android.com/apk/res/android:value(0x01010024)="activity-level-should-be-ignored" (Raw: "activity-level-should-be-ignored")
`;

// Captured with aapt2 2.20 from Maestro 2.11.0's maestro-app.apk (abridged):
// a resource-valued application meta-data and a service-level meta-data.
const MAESTRO_XMLTREE = `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: manifest (line=2)
    A: package="dev.mobile.maestro" (Raw: "dev.mobile.maestro")
      E: application (line=19)
        A: http://schemas.android.com/apk/res/android:debuggable(0x0101000f)=true
          E: meta-data (line=24)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.google.android.gms.version" (Raw: "com.google.android.gms.version")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)=@0x7f060000
          E: service (line=35)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="dev.mobile.maestro.input.MaestroInputMethodService" (Raw: "dev.mobile.maestro.input.MaestroInputMethodService")
              E: meta-data (line=43)
                A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.view.im" (Raw: "android.view.im")
                A: http://schemas.android.com/apk/res/android:resource(0x01010025)=@0x7f0b0000
`;

// Captured with aapt2 2.20 from the same linked APK (first lines).
const NOLI_BADGING = `package: name='codes.noli.mobile.dev' versionCode='' versionName='' platformBuildVersionName='16' platformBuildVersionCode='36' compileSdkVersion='36' compileSdkVersionCodename='16'
application: label='Noli Dev' icon=''
launchable-activity: name='codes.noli.mobile.dev.MainActivity'  label='' icon=''
`;

// Synthesized from adb's documented `devices -l` format (no device was attached
// when this was written; the empty listing below is captured from adb 37.0.1).
const ADB_DEVICES = `* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1
3A281FDJH00ABC         unauthorized usb:1-1 transport_id:2

`;

const PKG = "codes.noli.mobile.dev";
const INCOMPATIBLE =
  "adb: failed to install app.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package " +
  "codes.noli.mobile.dev signatures do not match newer version; ignoring!]";

function androidHost(now?: Date) {
  const fake = fakeHost({ env: { ANDROID_HOME: fakeAndroidHome(["36.0.0"]) }, now });
  fake.on("aapt2 dump badging", ok(NOLI_BADGING));
  fake.on("adb -s SERIAL shell getprop ro.product.model", ok("Pixel 9\n"));
  fake.on("adb -s SERIAL shell getprop ro.build.version.release", ok("16\n"));
  fake.on("adb -s SERIAL shell getprop ro.build.version.sdk", ok("36\n"));
  return fake;
}

function runLog(home: string): Record<string, unknown>[] {
  return readFileSync(path.join(home, ".cache", "noli-mobile", "device-runs.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("parseAdbDevices", () => {
  it("reads serial, state and qualifiers, skipping daemon notes", () => {
    expect(parseAdbDevices(ADB_DEVICES)).toEqual([
      {
        serial: "emulator-5554",
        state: "device",
        qualifiers: {
          product: "sdk_gphone64_arm64",
          model: "sdk_gphone64_arm64",
          device: "emu64a",
          transport_id: "1",
        },
      },
      {
        serial: "3A281FDJH00ABC",
        state: "unauthorized",
        qualifiers: { usb: "1-1", transport_id: "2" },
      },
    ]);
  });

  it("returns nothing for the empty listing", () => {
    expect(parseAdbDevices("List of devices attached\n\n")).toEqual([]);
  });
});

describe("aapt2 output", () => {
  it("reads the package name from dump badging", () => {
    expect(parseBadgingPackage(NOLI_BADGING)).toBe("codes.noli.mobile.dev");
    expect(() => parseBadgingPackage("ERROR: dump failed")).toThrow(/no package name/);
  });

  it("reads application-level meta-data and ignores activity meta-data", () => {
    const metaData = parseApplicationMetaData(NOLI_XMLTREE);
    expect(metaData.get("NOLI_NATIVE_FINGERPRINT")).toBe(
      "9b8eecc078cc6a85387848f94bd52f15b13bdc07",
    );
    expect(metaData.get("expo.modules.updates.ENABLED")).toBe("false");
    expect(metaData.size).toBe(2);
  });

  it("keeps resource references and skips service meta-data", () => {
    const metaData = parseApplicationMetaData(MAESTRO_XMLTREE);
    expect([...metaData]).toEqual([["com.google.android.gms.version", "@0x7f060000"]]);
  });

  it("does not split values containing ':' or '='", () => {
    const xml = `  E: manifest (line=1)
      E: application (line=2)
          E: meta-data (line=3)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="URL" (Raw: "URL")
            A: http://schemas.android.com/apk/res/android:value(0x01010024)="https://x/?a=b" (Raw: "https://x/?a=b")
`;
    expect(parseApplicationMetaData(xml).get("URL")).toBe("https://x/?a=b");
  });

  it("uses aapt2 from the newest build-tools", () => {
    const home = fakeAndroidHome(["9.0.0", "36.0.0", "33.0.0"]);
    expect(aapt2Path({ ANDROID_HOME: home })).toBe(
      path.join(home, "build-tools", "36.0.0", "aapt2"),
    );
    expect(() => aapt2Path({ ANDROID_HOME: fakeAndroidHome([]) })).toThrow(/No aapt2/);
  });
});

describe("installApk", () => {
  it("installs with -r", () => {
    const fake = androidHost();
    fake.on("adb -s SERIAL install -r app.apk", ok("Performing Streamed Install\nSuccess\n"));
    expect(installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: false })).toBe(false);
  });

  it("refuses to uninstall on INSTALL_FAILED_UPDATE_INCOMPATIBLE without --reset", () => {
    const fake = androidHost();
    fake.on("adb -s SERIAL install -r app.apk", fail(INCOMPATIBLE));
    expect(() => installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: false })).toThrow(
      UpdateIncompatibleError,
    );
    expect(() => installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: false })).toThrow(
      /mesh identity.*drafts.*--reset/s,
    );
    expect(fake.calls.some((call) => call.args.includes("uninstall"))).toBe(false);
  });

  it("uninstalls then installs with --reset", () => {
    const fake = androidHost();
    fake.on("adb -s SERIAL install -r app.apk", fail(INCOMPATIBLE));
    fake.on("adb -s SERIAL uninstall codes.noli.mobile.dev", ok("Success\n"));
    fake.on("adb -s SERIAL install app.apk", ok("Success\n"));
    expect(installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: true })).toBe(true);
    expect(fake.calls.map((call) => call.line).slice(-3)).toEqual([
      "adb -s SERIAL install -r app.apk",
      "adb -s SERIAL uninstall codes.noli.mobile.dev",
      "adb -s SERIAL install app.apk",
    ]);
  });

  it("never uninstalls for other install failures, even with --reset", () => {
    const fake = androidHost();
    fake.on(
      "adb -s SERIAL install -r app.apk",
      fail("Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]"),
    );
    expect(() => installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: true })).toThrow(
      CommandError,
    );
    expect(fake.calls.some((call) => call.args.includes("uninstall"))).toBe(false);
  });

  it("treats a Failure line as failure even when adb exits 0", () => {
    const fake = androidHost();
    fake.on(
      "adb -s SERIAL install -r app.apk",
      ok(`Performing Streamed Install\n${INCOMPATIBLE}\n`),
    );
    expect(() => installApk(fake.host, "SERIAL", "app.apk", PKG, { reset: false })).toThrow(
      UpdateIncompatibleError,
    );
  });
});

describe("main", () => {
  it("install exits 1 on an incompatible signature and logs the failed run", () => {
    const fake = androidHost();
    fake.on("adb -s SERIAL install -r app.apk", fail(INCOMPATIBLE));
    expect(main(["install", "SERIAL", "app.apk"], fake.host)).toBe(1);
    expect(fake.err.join("\n")).toMatch(/INSTALL_FAILED_UPDATE_INCOMPATIBLE/);
    expect(runLog(fake.host.home)).toEqual([
      expect.objectContaining({
        script: "android-device",
        action: "install",
        device: "SERIAL",
        model: "Pixel 9",
        osVersion: "Android 16 (API 36)",
        variant: "development",
        result: "failed",
      }),
    ]);
  });

  it("install --reset exits 0 and records model and OS version", () => {
    const fake = androidHost(new Date("2026-10-15T09:30:00Z"));
    fake.on("adb -s SERIAL install -r app.apk", fail(INCOMPATIBLE));
    fake.on("adb -s SERIAL uninstall", ok("Success\n"));
    fake.on("adb -s SERIAL install app.apk", ok("Success\n"));
    expect(main(["install", "SERIAL", "app.apk", "--reset"], fake.host)).toBe(0);
    expect(runLog(fake.host.home)).toEqual([
      {
        timestamp: "2026-10-15T09:30:00.000Z",
        script: "android-device",
        action: "install",
        device: "SERIAL",
        model: "Pixel 9",
        osVersion: "Android 16 (API 36)",
        variant: "development",
        result: "ok",
      },
    ]);
  });

  it("list prints model and OS for ready devices and a hint for unauthorized ones", () => {
    const fake = fakeHost();
    fake.on("adb devices -l", ok(ADB_DEVICES));
    fake.on("adb -s emulator-5554 shell getprop ro.product.model", ok("sdk_gphone64_arm64\n"));
    fake.on("adb -s emulator-5554 shell getprop ro.build.version.release", ok("16\n"));
    fake.on("adb -s emulator-5554 shell getprop ro.build.version.sdk", ok("36\n"));
    expect(main(["list"], fake.host)).toBe(0);
    expect(fake.out).toEqual([
      "emulator-5554\tsdk_gphone64_arm64\tAndroid 16 (API 36)\tdevice",
      "3A281FDJH00ABC\tunauthorized (accept the USB debugging prompt on the phone)",
    ]);
  });

  it("launch starts <package>/.MainActivity and fails on an am error", () => {
    const fake = androidHost();
    fake.on(
      "adb -s SERIAL shell am start -W -n codes.noli.mobile.preview/.MainActivity",
      ok(
        "Starting: Intent { cmp=codes.noli.mobile.preview/.MainActivity }\nStatus: ok\nComplete\n",
      ),
    );
    expect(main(["launch", "SERIAL", "codes.noli.mobile.preview"], fake.host)).toBe(0);
    fake.on(
      "adb -s SERIAL shell am start -W -n codes.noli.mobile/.MainActivity",
      ok(
        "Starting: Intent { cmp=codes.noli.mobile/.MainActivity }\nError type 3\n" +
          "Error: Activity class {codes.noli.mobile/codes.noli.mobile.MainActivity} does not exist.\n",
      ),
    );
    expect(main(["launch", "SERIAL", "codes.noli.mobile"], fake.host)).toBe(1);
    expect(runLog(fake.host.home).map((entry) => [entry.variant, entry.result])).toEqual([
      ["preview", "ok"],
      ["production", "failed"],
    ]);
  });

  it("smoke runs the dev-client flow through adb reverse for the development package", () => {
    const fake = androidHost();
    fake.on("adb -s SERIAL install -r app.apk", ok("Success\n"));
    fake.on("adb -s SERIAL reverse tcp:8081 tcp:8081", ok("8081\n"));
    fake.on("maestro", ok());
    expect(main(["smoke", "SERIAL", "app.apk"], fake.host)).toBe(0);
    expect(fake.calls.at(-1)?.line).toBe(
      "maestro --device SERIAL test -e APP_ID=codes.noli.mobile.dev " +
        "-e DEV_SERVER_URL=http%3A%2F%2Flocalhost%3A8081 e2e/smoke-dev-client.yaml",
    );
  });

  it("smoke --output passes Maestro's --test-output-dir", () => {
    const fake = androidHost();
    fake.on(
      "aapt2 dump badging",
      ok("package: name='codes.noli.mobile' versionCode='1' versionName='0.1.0'\n"),
    );
    fake.on("adb -s SERIAL install -r app.apk", ok("Success\n"));
    fake.on("maestro", ok());
    expect(main(["smoke", "SERIAL", "app.apk", "--output", "/tmp/maestro-out"], fake.host)).toBe(0);
    expect(fake.calls.at(-1)?.line).toBe(
      "maestro --device SERIAL test --test-output-dir /tmp/maestro-out " +
        "-e APP_ID=codes.noli.mobile -e SCHEME=noli e2e/smoke.yaml e2e/nav-map.yaml",
    );
  });

  it("smoke runs e2e/smoke.yaml and the nav map in the variant's scheme for release packages and fails when Maestro fails", () => {
    const fake = androidHost();
    fake.on(
      "aapt2 dump badging",
      ok("package: name='codes.noli.mobile.preview' versionCode='1' versionName='0.1.0'\n"),
    );
    fake.on("adb -s SERIAL install -r app.apk", ok("Success\n"));
    fake.on("maestro", fail("Flow failed", 1));
    expect(main(["smoke", "SERIAL", "app.apk"], fake.host)).toBe(1);
    expect(fake.calls.at(-1)?.line).toBe(
      "maestro --device SERIAL test -e APP_ID=codes.noli.mobile.preview " +
        "-e SCHEME=noli-preview e2e/smoke.yaml e2e/nav-map.yaml",
    );
  });

  it("rejects unknown actions and missing arguments", () => {
    const fake = fakeHost();
    expect(main(["install", "SERIAL"], fake.host)).toBe(1);
    expect(main(["uninstall", "SERIAL", "x"], fake.host)).toBe(1);
    expect(fake.calls).toEqual([]);
  });
});
