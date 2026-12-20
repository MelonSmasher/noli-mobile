import { describe, expect, it } from "vite-plus/test";

import {
  assessGradleDependencies,
  assessManifest,
  assessPodfileLock,
} from "./check-native-dependencies.mts";

const attribute = (name: string) =>
  `    A: http://schemas.android.com/apk/res/android:name(0x01010003)="${name}" (Raw: "${name}")`;

/** `aapt2 dump xmltree` output for a manifest with these elements and names. */
const manifest = (...elements: ReadonlyArray<readonly [string, string]>) =>
  [
    "N: android=http://schemas.android.com/apk/res/android (line=2)",
    "  E: manifest (line=2)",
    ...elements.flatMap(([element, name]) => [`    E: ${element} (line=3)`, attribute(name)]),
  ].join("\n");

describe("the merged manifest", () => {
  it("passes the allowed permissions, each variant's receiver permission and the picker marker", () => {
    expect(
      assessManifest(
        manifest(
          ["uses-permission", "android.permission.INTERNET"],
          ["uses-permission", "codes.noli.mobile.preview.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"],
          ["service", "com.google.android.gms.metadata.ModuleDependencies"],
          ["action", "com.google.android.gms.metadata.MODULE_DEPENDENCIES"],
        ),
      ),
    ).toEqual([]);
  });

  it("fails a new permission, ML Kit, Firebase and any other Play services name", () => {
    expect(
      assessManifest(
        manifest(
          ["uses-permission", "android.permission.READ_CONTACTS"],
          ["uses-permission", "com.example.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"],
          ["meta-data", "com.google.mlkit.vision.DEPENDENCIES"],
          ["service", "com.google.firebase.components.ComponentDiscoveryService"],
          ["activity", "com.google.android.gms.common.api.GoogleApiActivity"],
        ),
      ),
    ).toEqual([
      "permission android.permission.READ_CONTACTS is not on the allowed list",
      "permission com.example.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION is not on the allowed list",
      "meta-data com.google.mlkit.vision.DEPENDENCIES",
      "service com.google.firebase.components.ComponentDiscoveryService",
      "activity com.google.android.gms.common.api.GoogleApiActivity",
    ]);
    expect(assessManifest("not a dump")).toEqual(["the manifest dump has no manifest element"]);
  });
});

describe("the Gradle dependency tree", () => {
  const report = (...lines: ReadonlyArray<string>) =>
    ["releaseRuntimeClasspath - Runtime classpath of '/release'.", ...lines].join("\n");

  it("fails Google's ML Kit, Firebase, Play services and datatransport, however deep", () => {
    expect(
      assessGradleDependencies(
        report(
          "+--- androidx.core:core:1.16.0",
          "|    \\--- com.google.mlkit:barcode-scanning:17.3.0",
          "\\--- com.google.firebase:firebase-messaging:24.1.0 -> 24.1.2",
          "     +--- com.google.android.gms:play-services-base:18.5.0",
          "     \\--- com.google.android.datatransport:transport-api:3.2.0 (*)",
        ),
      ),
    ).toEqual([
      "dependency com.google.android.datatransport:transport-api",
      "dependency com.google.android.gms:play-services-base",
      "dependency com.google.firebase:firebase-messaging",
      "dependency com.google.mlkit:barcode-scanning",
    ]);
  });

  it("passes other Google libraries, and refuses a report of another configuration", () => {
    expect(
      assessGradleDependencies(
        report(
          "+--- com.google.android.material:material:1.12.0",
          "\\--- com.google.guava:guava:33",
        ),
      ),
    ).toEqual([]);
    expect(assessGradleDependencies("debugRuntimeClasspath\n")).toEqual([
      "the dependency report is not releaseRuntimeClasspath's",
    ]);
  });
});

describe("the Podfile.lock", () => {
  it("fails Firebase, Google's utilities and App Check, and passes the rest", () => {
    const lock = [
      "PODS:",
      "  - ExpoModulesCore (58.0.1):",
      "    - React-Core",
      "  - FirebaseCore (11.0.0):",
      '  - "GoogleUtilities/Environment (8.0.0)"',
      "  - AppCheckCore (11.0.0)",
      "",
      "DEPENDENCIES:",
      "  - FirebaseNotListedHere",
    ].join("\n");
    expect(assessPodfileLock(lock)).toEqual([
      "pod AppCheckCore",
      "pod FirebaseCore",
      "pod GoogleUtilities",
    ]);
    expect(assessPodfileLock("not a lock")).toEqual(["not a Podfile.lock"]);
  });
});
