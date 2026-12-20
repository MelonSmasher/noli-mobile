import { describe, expect, it } from "vite-plus/test";

import {
  assessGradleDependencies,
  assessManifest,
  assessPodfileLock,
  assessResolvedSwiftPackages,
  assessSwiftPackages,
} from "./check-native-dependencies.mts";

const ANDROID = "http://schemas.android.com/apk/res/android";

/** `aapt2 dump xmltree` output: each line is `[depth, "E: element"]` or an attribute. */
const dump = (...lines: ReadonlyArray<readonly [number, string]>) =>
  [
    `N: android=${ANDROID} (line=2)`,
    "  E: manifest (line=2)",
    "      E: uses-permission (line=3)",
    `        A: ${ANDROID}:name(0x01010003)="android.permission.INTERNET" (Raw: "android.permission.INTERNET")`,
    "      E: uses-permission (line=4)",
    `        A: ${ANDROID}:name(0x01010003)="android.permission.ACCESS_NETWORK_STATE" (Raw: "android.permission.ACCESS_NETWORK_STATE")`,
    ...lines.map(([depth, text]) => `${"  ".repeat(depth + 2)}${text}`),
  ].join("\n");
const element = (depth: number, name: string): [number, string] => [depth, `E: ${name} (line=3)`];
const named = (depth: number, value: string): [number, string] => [
  depth + 1,
  `A: ${ANDROID}:name(0x01010003)="${value}" (Raw: "${value}")`,
];
const attribute = (depth: number, name: string, value: string): [number, string] => [
  depth + 1,
  `A: ${ANDROID}:${name}(0x0101000e)=${value}`,
];
const permission = (value: string) => [element(1, "uses-permission"), named(1, value)];
/** expo-image-picker's marker, enabled or not, as the merged manifest declares it. */
const pickerMarker = (enabled: string, ...extra: ReadonlyArray<[number, string]>) => [
  element(2, "service"),
  named(2, "com.google.android.gms.metadata.ModuleDependencies"),
  attribute(2, "enabled", enabled),
  ...extra,
  element(3, "intent-filter"),
  element(4, "action"),
  named(4, "com.google.android.gms.metadata.MODULE_DEPENDENCIES"),
];

describe("the merged manifest", () => {
  it("passes the allowed permissions, each variant's receiver permission and the disabled picker marker", () => {
    expect(
      assessManifest(
        dump(
          ...permission("android.permission.INTERNET"),
          ...permission("codes.noli.mobile.preview.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"),
          element(1, "application"),
          ...pickerMarker("false"),
        ),
      ),
    ).toEqual([]);
  });

  it("fails a new or unreadable permission, and ML Kit, Firebase and datatransport anywhere", () => {
    expect(
      assessManifest(
        dump(
          ...permission("android.permission.READ_CONTACTS"),
          ...permission("com.example.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"),
          element(1, "uses-permission"),
          [2, `A: ${ANDROID}:name(0x01010003)=@0x7f120001`],
          element(1, "application"),
          element(2, "meta-data"),
          named(2, "com.google.mlkit.vision.DEPENDENCIES"),
          element(2, "service"),
          named(2, "com.google.firebase.components.ComponentDiscoveryService"),
          element(2, "provider"),
          named(2, "com.google.android.datatransport.runtime.Provider"),
        ),
      ),
    ).toEqual([
      "permission android.permission.READ_CONTACTS is not on the allowed list",
      "permission com.example.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION is not on the allowed list",
      "uses-permission with an unreadable name: @0x7f120001",
      'meta-data name="com.google.mlkit.vision.DEPENDENCIES"',
      'service name="com.google.firebase.components.ComponentDiscoveryService"',
      'provider name="com.google.android.datatransport.runtime.Provider"',
    ]);
    expect(assessManifest("not a dump")).toEqual(["the manifest dump has no manifest element"]);
    expect(
      assessManifest(
        [
          "  E: manifest (line=2)",
          "    E: uses-permission-fake (line=3)",
          `      A: ${ANDROID}:name(0x01010003)="android.permission.INTERNET"`,
          "    E: uses-permission-fake (line=4)",
          `      A: ${ANDROID}:name(0x01010003)="android.permission.ACCESS_NETWORK_STATE"`,
        ].join("\n"),
      ),
    ).toEqual([
      "the manifest lacks android.permission.INTERNET, which Mesh Core needs",
      "the manifest lacks android.permission.ACCESS_NETWORK_STATE, which Mesh Core needs",
    ]);
    // A permission capped at an old SDK isn't requested on today's phones.
    expect(
      assessManifest(
        [
          "  E: manifest (line=2)",
          "    E: uses-permission (line=3)",
          `      A: ${ANDROID}:name(0x01010003)="android.permission.INTERNET"`,
          `      A: ${ANDROID}:maxSdkVersion(0x01010271)=22`,
          "    E: uses-permission (line=4)",
          `      A: ${ANDROID}:name(0x01010003)="android.permission.ACCESS_NETWORK_STATE"`,
        ].join("\n"),
      ),
    ).toEqual(["the manifest lacks android.permission.INTERNET, which Mesh Core needs"]);
    for (const [condition, value] of [
      ["requiredFeature(0x0101064f)", '"android.hardware.wifi"'],
      ["requiredNotFeature(0x01010650)", '"android.hardware.telephony"'],
    ]) {
      expect(
        assessManifest(
          [
            "  E: manifest (line=2)",
            "    E: uses-permission (line=3)",
            `      A: ${ANDROID}:name(0x01010003)="android.permission.INTERNET"`,
            `      A: ${ANDROID}:${condition}=${value}`,
            "    E: uses-permission (line=4)",
            `      A: ${ANDROID}:name(0x01010003)="android.permission.ACCESS_NETWORK_STATE"`,
          ].join("\n"),
        ),
      ).toContain("the manifest lacks android.permission.INTERNET, which Mesh Core needs");
    }
    expect(assessManifest("  E: manifest (line=2)")).toEqual([
      "the manifest lacks android.permission.INTERNET, which Mesh Core needs",
      "the manifest lacks android.permission.ACCESS_NETWORK_STATE, which Mesh Core needs",
    ]);
  });

  it("allows Play services only as the disabled picker marker's own name", () => {
    expect(
      assessManifest(
        dump(
          element(1, "application"),
          ...pickerMarker("false", [
            3,
            `A: ${ANDROID}:permission(0x01010006)="com.google.android.gms.permission.AD_ID"`,
          ]),
        ),
      ),
    ).toEqual(['service permission="com.google.android.gms.permission.AD_ID"']);
  });

  it("reads the picker marker's enabled flag only in the android namespace's URI", () => {
    for (const enabled of [`A: enabled="false"`, `A: android:enabled(0x0101000e)=false`]) {
      expect(
        assessManifest(
          dump(
            element(1, "application"),
            element(2, "service"),
            named(2, "com.google.android.gms.metadata.ModuleDependencies"),
            [3, enabled],
          ),
        ),
      ).toEqual(['service name="com.google.android.gms.metadata.ModuleDependencies"']);
    }
  });

  it("allows Play services only as the disabled picker marker", () => {
    expect(assessManifest(dump(element(1, "application"), ...pickerMarker("true")))).toEqual([
      'service name="com.google.android.gms.metadata.ModuleDependencies"',
      'action name="com.google.android.gms.metadata.MODULE_DEPENDENCIES"',
    ]);
    expect(
      assessManifest(
        dump(
          element(1, "application"),
          element(2, "activity"),
          named(2, "com.example.Picker"),
          element(3, "intent-filter"),
          element(4, "action"),
          named(4, "com.google.android.gms.metadata.MODULE_DEPENDENCIES"),
          element(2, "activity"),
          named(2, "com.google.android.gms.common.api.GoogleApiActivity"),
        ),
      ),
    ).toEqual([
      'action name="com.google.android.gms.metadata.MODULE_DEPENDENCIES"',
      'activity name="com.google.android.gms.common.api.GoogleApiActivity"',
    ]);
  });

  it("fails an attribute given twice, and a name or permission given by reference", () => {
    expect(
      assessManifest(
        dump(
          element(1, "uses-permission"),
          named(1, "android.permission.READ_CONTACTS"),
          [2, `A: name="android.permission.INTERNET"`],
          element(1, "application"),
          element(2, "service"),
          named(2, "com.example.Tunnel"),
          [3, `A: ${ANDROID}:permission(0x01010006)=@0x7f120002`],
        ),
      ),
    ).toEqual([
      "uses-permission gives name twice, which would hide one of them",
      "service permission is a reference, not text: @0x7f120002",
    ]);
    // Only resource attributes may hold a reference; an authority can't.
    expect(
      assessManifest(
        dump(
          element(1, "application"),
          attribute(1, "icon", "@0x7f0d0000"),
          element(2, "provider"),
          named(2, "com.example.Provider"),
          attribute(2, "authorities", "@0x7f120003"),
        ),
      ),
    ).toEqual(["provider authorities is a reference, not text: @0x7f120003"]);
  });

  it("reads a namespaced element by its local name, and fails a line it can't read", () => {
    expect(
      assessManifest(
        dump(
          [1, `E: ${ANDROID}:uses-permission (line=9)`],
          named(1, "android.permission.READ_CONTACTS"),
        ),
      ),
    ).toEqual(["permission android.permission.READ_CONTACTS is not on the allowed list"]);
    expect(assessManifest(dump([1, "E: /x (line=9)"]))).toEqual([
      "the manifest dump has a line this gate can't read: E: /x (line=9)",
    ]);
  });

  it("fails a line it can't read whole, so a value with a newline can't add lines", () => {
    // A label whose value runs over three lines, its middle line shaped like an attribute.
    expect(
      assessManifest(
        dump(
          element(1, "uses-permission"),
          [2, `A: ${ANDROID}:label(0x01010001)="x`],
          [2, `A: ${ANDROID}:name(0x01010003)="android.permission.CAMERA"`],
          [2, `" (Raw: "x`],
          named(1, "android.permission.READ_CONTACTS"),
          [2, `T: 'text'`],
        ),
      ),
    ).toEqual([
      `the manifest dump has a line this gate can't read: A: ${ANDROID}:label(0x01010001)="x`,
      `the manifest dump has a line this gate can't read: " (Raw: "x`,
      "the manifest dump has a line this gate can't read: T: 'text'",
    ]);
  });

  it("fails anything that offers or binds a VPN service", () => {
    expect(
      assessManifest(
        dump(
          element(1, "application"),
          element(2, "service"),
          named(2, "com.example.Tunnel"),
          [3, `A: ${ANDROID}:permission(0x01010006)="android.permission.BIND_VPN_SERVICE"`],
          element(3, "intent-filter"),
          element(4, "action"),
          named(4, "android.net.VpnService"),
        ),
      ),
    ).toEqual([
      'service permission="android.permission.BIND_VPN_SERVICE": a VPN service',
      'action name="android.net.VpnService": a VPN service',
    ]);
  });
});

describe("the Gradle dependency tree", () => {
  const report = (...lines: ReadonlyArray<string>) =>
    [
      "releaseRuntimeClasspath - Runtime classpath of '/release'.",
      "+--- com.facebook.react:react-android -> 0.88.1",
      ...lines,
    ].join("\n");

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

  it("ignores a version constraint that resolves nothing", () => {
    expect(
      assessGradleDependencies(report("+--- com.google.android.gms:play-services-bom:21.0.0 (c)")),
    ).toEqual([]);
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
    expect(assessGradleDependencies("releaseRuntimeClasspath\nNo dependencies\n")).toEqual([
      "control: React Native was not read from the dependency report",
    ]);
    expect(
      assessGradleDependencies(
        "releaseRuntimeClasspath\n+--- com.facebook.react:react-android:0.88.1 (c)\n",
      ),
    ).toEqual(["control: React Native was not read from the dependency report"]);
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
      "  - 'GoogleMLKit/BarcodeScanning (7.0.0)'",
      "  - AppCheckCore (11.0.0)",
      '  - "\\u0046irebaseInstallations (11.0.0)"',
      "",
      "DEPENDENCIES:",
      "  - FirebaseNotListedHere",
    ].join("\n");
    expect(assessPodfileLock(lock)).toEqual([
      "pod AppCheckCore",
      "pod FirebaseCore",
      "pod FirebaseInstallations",
      "pod GoogleMLKit",
      "pod GoogleUtilities",
    ]);
    expect(assessPodfileLock("not a lock")).toEqual(["not a Podfile.lock"]);
    expect(assessPodfileLock("PODS: []\n\nDEPENDENCIES:\n")).toEqual([
      "control: ExpoModulesCore was not read from the lock",
    ]);
  });
});

describe("Swift packages", () => {
  it("fails Firebase and Google's measurement packages an Xcode project names", () => {
    const project = [
      "// !$*UTF8*$!",
      "objects = {",
      "/* Begin XCRemoteSwiftPackageReference section */",
      '    repositoryURL = "https://github.com/firebase/firebase-ios-sdk";',
      '    repositoryURL = "https://github.com/google/GoogleAppMeasurement.git";',
      "    repositoryURL = https://github.com/apple/swift-collections;",
      '\trepositoryURL="https://github.com/google/app-check";',
      '\t"repositoryURL" = "https://github.com/firebase/firebase-ios-sdk-mirror";',
      '\trelativePath = "../GoogleUtilities";',
      "\tproductName = FirebaseAnalytics;",
      '\tproductName = "Noli Preview";',
    ].join("\n");
    expect(assessSwiftPackages(project)).toEqual([
      "Swift package https://github.com/firebase/firebase-ios-sdk",
      "Swift package https://github.com/google/GoogleAppMeasurement.git",
      "Swift package https://github.com/google/app-check",
      "Swift package https://github.com/firebase/firebase-ios-sdk-mirror",
      "Swift package ../GoogleUtilities",
      "Swift package FirebaseAnalytics",
    ]);
    // A comment is read past; a key inside a longer name neither counts nor reads.
    expect(
      assessSwiftPackages(
        '// !$*UTF8*$!\nobjects = {\n\trepositoryURL = "https://github.com/firebase/firebase-ios-sdk" /* mirror */;\n\tmyproductName = Safe;',
      ),
    ).toEqual(["Swift package https://github.com/firebase/firebase-ios-sdk"]);
    expect(
      assessSwiftPackages(
        '// !$*UTF8*$!\nobjects = {\n\trepositoryURL = "https://example.com/x" "y";',
      ),
    ).toEqual(["a repositoryURL this gate can't read"]);
    // A key inside a string is no key; an escaped key or value is read as Xcode reads it.
    expect(
      assessSwiftPackages(
        [
          "// !$*UTF8*$!",
          "objects = {",
          '\tshellScript = "echo productName = FirebaseAnalytics;\\n";',
          '\t"repositor\\U0079URL" = "https://github.com/Fire\\U0062ase/x";',
        ].join("\n"),
      ),
    ).toEqual(["Swift package https://github.com/Firebase/x"]);
    expect(assessSwiftPackages('// !$*UTF8*$!\n\tname = "unterminated;')).toEqual([
      "an Xcode project this gate can't read",
    ]);
    // A carriage return ends the header's comment; a project with no objects wasn't read.
    expect(
      assessSwiftPackages(
        '// !$*UTF8*$!\robjects = {\rrepositoryURL = "https://github.com/firebase/x";\r};',
      ),
    ).toEqual(["Swift package https://github.com/firebase/x"]);
    expect(assessSwiftPackages("// !$*UTF8*$!\n{ archiveVersion = 1; }")).toEqual([
      "an Xcode project this gate can't read",
    ]);
    expect(assessSwiftPackages("// !$*UTF8*$!\nobjects = { path = UIKit+AFNetworking; };")).toEqual(
      [],
    );
    expect(assessSwiftPackages("PODS:\n")).toEqual(["not an Xcode project file"]);
  });
});

describe("resolved Swift packages", () => {
  it("fails a denied package anywhere in the resolved graph, in either format", () => {
    const pins = [
      { identity: "swift-collections", location: "https://github.com/apple/swift-collections" },
      { identity: "googleutilities", location: "https://github.com/google/GoogleUtilities" },
    ];
    expect(assessResolvedSwiftPackages(JSON.stringify({ pins, version: 2 }))).toEqual([
      "Swift package googleutilities https://github.com/google/GoogleUtilities",
    ]);
    expect(
      assessResolvedSwiftPackages(
        JSON.stringify({
          object: {
            pins: [{ package: "Firebase", repositoryURL: "https://github.com/firebase/x" }],
          },
          version: 1,
        }),
      ),
    ).toEqual(["Swift package Firebase https://github.com/firebase/x"]);
    expect(assessResolvedSwiftPackages("not json")).toEqual([
      "a Package.resolved this gate can't read",
    ]);
  });
});
