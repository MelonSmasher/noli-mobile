import { readFileSync } from "node:fs";
import path from "node:path";

import {
  applicationAttribute,
  assessManifest,
  manifestPackage,
  manifestStrings,
} from "./android-manifest";

// Shaped like `aapt2 dump xmltree --file AndroidManifest.xml` (build-tools 37)
// of a CI development APK, cut to the relevant elements.
const ANDROID = "http://schemas.android.com/apk/res/android";
const attribute = (name: string, id: string, value: string) =>
  `        A: ${ANDROID}:${name}(${id})="${value}" (Raw: "${value}")`;
const permission = (value: string) =>
  `      E: uses-permission (line=12)\n${attribute("name", "0x01010003", value)}`;
const CLEAN = [
  "N: android=http://schemas.android.com/apk/res/android (line=2)",
  "  E: manifest (line=2)",
  permission("android.permission.INTERNET"),
  permission("android.permission.ACCESS_NETWORK_STATE"),
  "      E: application (line=60)",
  "          E: service (line=254)",
  attribute("permission", "0x01010006", "android.permission.BIND_JOB_SERVICE"),
].join("\n");
const VPN_SERVICE = [
  "          E: service (line=300)",
  attribute("permission", "0x01010006", "android.permission.BIND_VPN_SERVICE"),
  "            E: intent-filter (line=301)",
  "              E: action (line=302)",
  attribute("name", "0x01010003", "android.net.VpnService"),
].join("\n");

describe("assessManifest", () => {
  it("reads the raw attribute values", () => {
    expect(manifestStrings(CLEAN)).toEqual([
      "android.permission.INTERNET",
      "android.permission.ACCESS_NETWORK_STATE",
      "android.permission.BIND_JOB_SERVICE",
    ]);
  });

  it("accepts a manifest without a VPN that may use the network", () => {
    expect(assessManifest(CLEAN)).toEqual([]);
  });

  it("rejects a merged VpnService, its bind permission and its intent action", () => {
    expect(assessManifest(`${CLEAN}\n${VPN_SERVICE}`)).toEqual([
      "declares android.permission.BIND_VPN_SERVICE",
      "declares android.net.VpnService",
    ]);
  });

  it("rejects a manifest that cannot report the network to Mesh Core", () => {
    expect(assessManifest(CLEAN.replace(/.*ACCESS_NETWORK_STATE.*\n?/g, ""))).toEqual([
      "does not request android.permission.ACCESS_NETWORK_STATE",
    ]);
  });

  it("fails on output it cannot read instead of passing it", () => {
    expect(assessManifest("")).toEqual(["the manifest dump has no attribute values"]);
  });
});

describe("predictive back in the app's manifest", () => {
  // aapt2 (build-tools 36) dump of a CI preview APK.
  const PREVIEW = readFileSync(
    path.join(__dirname, "..", "..", "tests", "fixtures", "aapt2-manifest-preview.txt"),
    "utf8",
  );
  const ATTRIBUTE = /^.*android:enableOnBackInvokedCallback\(0x[0-9a-f]+\)=true\n/m;

  it("reads the package and the <application> attribute", () => {
    expect(manifestPackage(PREVIEW)).toBe("codes.noli.mobile.preview");
    expect(applicationAttribute(PREVIEW, "enableOnBackInvokedCallback")).toBe("true");
    expect(applicationAttribute(PREVIEW, "name")).toBe("codes.noli.mobile.preview.MainApplication");
    expect(assessManifest(PREVIEW)).toEqual([]);
  });

  it("rejects an app manifest without the attribute", () => {
    expect(ATTRIBUTE.test(PREVIEW)).toBe(true);
    expect(assessManifest(PREVIEW.replace(ATTRIBUTE, ""))).toEqual([
      'android:enableOnBackInvokedCallback is absent, not "true" (predictive back)',
    ]);
  });

  it("rejects an app manifest that opts out", () => {
    expect(
      assessManifest(PREVIEW.replace(ATTRIBUTE, (line) => line.replace("=true", "=false"))),
    ).toEqual(['android:enableOnBackInvokedCallback is "false", not "true" (predictive back)']);
  });

  it("does not take the attribute from another element", () => {
    const moved = PREVIEW.replace(ATTRIBUTE, "").replace(
      /^(\s*)E: activity\b.*\n/m,
      (activity, indent: string) =>
        `${activity}${indent}  A: http://schemas.android.com/apk/res/android:enableOnBackInvokedCallback(0x0101066c)=true\n`,
    );
    expect(moved).not.toBe(PREVIEW.replace(ATTRIBUTE, ""));
    expect(applicationAttribute(moved, "enableOnBackInvokedCallback")).toBeUndefined();
  });

  it("does not require it of test APKs", () => {
    const testApk = PREVIEW.replace(ATTRIBUTE, "").replace(
      'package="codes.noli.mobile.preview" (Raw: "codes.noli.mobile.preview")',
      'package="codes.noli.mobile.runtime.test" (Raw: "codes.noli.mobile.runtime.test")',
    );
    expect(manifestPackage(testApk)).toBe("codes.noli.mobile.runtime.test");
    expect(assessManifest(testApk)).toEqual([]);
  });
});
