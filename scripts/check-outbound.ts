// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time check over tracked files.
/**
 * The static outbound gate (section 10.2 of .noli-port/PORT-PLAN.md), run on every pull request:
 * no manifest or the lockfile names a telemetry, account or push dependency, no app source names
 * a removed destination, and no native build file pulls in Google's ML Kit, Firebase or Play
 * services. Each search first proves it can find something that does exist.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const APP = "apps/mobile";

const failures: string[] = [];
function check(condition: boolean, message: string): void {
  console.log(`  ${condition ? "ok" : "FAILED"}: ${message}`);
  if (!condition) failures.push(message);
}

function tracked(...pathspecs: string[]): string[] {
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        NodeFS.statSync(NodePath.join(ROOT, file), { throwIfNoEntry: false })?.isFile() === true,
    );
}

const read = (file: string) => NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8");

// Manifests and the lockfile.
const DENIED_PACKAGES: ReadonlyArray<readonly [string, (name: string) => boolean]> = [
  ["@clerk/*", (name) => name.startsWith("@clerk/")],
  ["expo-updates", (name) => name === "expo-updates"],
  ["expo-observe", (name) => name === "expo-observe"],
  // Push through Firebase Messaging, removed with the relay (section 10.1).
  ["expo-notifications", (name) => name === "expo-notifications"],
  ["firebase", (name) => name === "firebase" || name.startsWith("@firebase/")],
  ["@sentry/*", (name) => name.startsWith("@sentry/")],
  ["posthog", (name) => name.includes("posthog")],
  ["@react-native-firebase/*", (name) => name.startsWith("@react-native-firebase/")],
];

function manifestPackageNames(file: string): string[] {
  const manifest = JSON.parse(read(file)) as Record<string, unknown>;
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap(
    (field) => Object.keys((manifest[field] as Record<string, string> | undefined) ?? {}),
  );
}

// Every `name@version` the lockfile and the workspace files mention, catalogs and patches too.
function lockedPackageNames(file: string): string[] {
  const names = new Set<string>();
  for (const match of read(file).matchAll(
    /(?:^|[\s'"/])((?:@[\w.-]+\/)?[\w.-]+)@(?:\d|npm:|catalog:)/gm,
  )) {
    names.add(match[1]!);
  }
  for (const match of read(file).matchAll(/^\s+['"]?((?:@[\w.-]+\/)?[\w.-]+)['"]?:\s/gm)) {
    names.add(match[1]!);
  }
  return [...names];
}

// The root's, the app's and every native module's: a module can declare a dependency too.
const manifests = tracked("package.json", `${APP}/package.json`, `${APP}/modules/*/package.json`);
const lockfiles = tracked("pnpm-lock.yaml", "pnpm-workspace.yaml", "pnpm-workspace.mobile.yaml");
const packageNames = new Set([
  ...manifests.flatMap(manifestPackageNames),
  ...lockfiles.flatMap(lockedPackageNames),
]);
check(
  manifests.length >= 2 && lockfiles.length === 3 && packageNames.has("expo"),
  `control: ${manifests.length} manifests and ${lockfiles.length} lock and workspace files name a real dependency (expo)`,
);
for (const [label, denied] of DENIED_PACKAGES) {
  const found = [...packageNames].filter(denied);
  check(
    found.length === 0,
    `no manifest or lockfile names ${label}${found.length ? `: ${found.join(", ")}` : ""}`,
  );
}

// App source. "relay" alone also names the MCP app's message relay, so the pattern is the hosted
// relay's own names; "axiom" alone also names an MCP server in an example, so it is the host.
// The app's own files and the patches applied to its dependencies.
const SOURCE = [...tracked(APP), ...tracked("patches")].filter((file) =>
  /\.(?:[cm]?[jt]sx?|json|kt|swift|mm?|java|c|cc|cpp|hpp|h|inc|xml|plist|entitlements|html|css|sh|rb|cmake|gradle|kts|podspec|patch)$|(?:\/CMakeLists\.txt|\/Podfile)$/.test(
    file,
  ),
);
const SOURCE_PATTERNS: ReadonlyArray<RegExp> = [
  /t3\.codes/i,
  /axiom\.co\b/i,
  /u\.expo\.dev/i,
  // The rename turns every T3 host into a noli.codes one, so the whole domain is denied.
  /noli\.codes/i,
  /managedRelay|relay[_-]?(?:Managed|Url|Token|Session|Config|Environments?|Discovery|Issuer|Host)\b|Relay(?:Connection|Client|Device|Environment|HostRequest|Mobile|WriteScope|Tracing)|relay\.(?:t3|noli)/i,
  /clerk/i,
];
// The composer recognises a copied thread link by this prefix; nothing loads it.
const THREAD_LINK_PREFIX = "https://app.noli.codes/threads/";
const withoutThreadLinks = (text: string) => text.replaceAll(THREAD_LINK_PREFIX, "");
const deniedBy = (patterns: ReadonlyArray<RegExp>, text: string) =>
  patterns.some((pattern) => pattern.test(text));

// Each pattern set must catch every planted form and pass every allowed one before its search counts.
const SOURCE_FIXTURES = {
  denied: [
    "https://t3.codes",
    "https://api.axiom.co/v1/traces",
    "https://u.expo.dev/project",
    "https://noli.codes",
    "https://app.noli.codes/pair?host=x",
    "wss://relay.noli.codes/v1",
    "managedRelay",
    "NOLI_RELAY_URL",
    "relayUrl",
    "RelayTracing",
    "clerk.noli.codes",
  ],
  allowed: [`${THREAD_LINK_PREFIX}destination/local-thread`, "mcpAppRelayDocument", "relaySecret"],
};
for (const text of SOURCE_FIXTURES.denied) {
  check(
    deniedBy(SOURCE_PATTERNS, withoutThreadLinks(text)),
    `control: the source patterns catch ${text}`,
  );
}
for (const text of SOURCE_FIXTURES.allowed) {
  check(
    !deniedBy(SOURCE_PATTERNS, withoutThreadLinks(text)),
    `control: the source patterns pass ${text}`,
  );
}

const sourceText = new Map(SOURCE.map((file) => [file, withoutThreadLinks(read(file))]));
const sourceHits = (pattern: RegExp) =>
  [...sourceText].filter(([, text]) => pattern.test(text)).map(([file]) => file);
check(
  sourceHits(/PlatformConnectionSource/).length > 0,
  `control: the source search reads ${SOURCE.length} files and finds a symbol that exists (PlatformConnectionSource)`,
);
for (const pattern of SOURCE_PATTERNS) {
  const found = sourceHits(pattern);
  check(
    found.length === 0,
    `no app source matches ${pattern}${found.length ? `: ${found.slice(0, 3).join(", ")}` : ""}`,
  );
}

// Native build files. The native dependency gate resolves the real graph at promotion; this
// catches a declaration on every pull request.
const NATIVE = [...tracked(APP), ...tracked("patches")].filter((file) =>
  /(?:\.gradle(?:\.kts)?|\.podspec|Podfile|AndroidManifest\.xml|app\.config\.ts|plugins?\/.+\.[cm]?[jt]s|app\.plugin\.[cm]?[jt]s|\.patch)$/.test(
    file,
  ),
);
// A plugin that strips an entry from the merged manifest has to name it.
const REMOVED_BY_NAME = new Map([
  [`${APP}/plugins/withoutCameraDocumentScanner.cjs`, "com.google.mlkit.vision.DEPENDENCIES"],
]);
const nativeText = new Map(
  NATIVE.map((file) => {
    const removed = REMOVED_BY_NAME.get(file);
    return [file, removed === undefined ? read(file) : read(file).replaceAll(removed, "")];
  }),
);
check(
  [...nativeText.values()].some((text) => text.includes("expo-modules-core")),
  `control: ${NATIVE.length} native build files read, and they name a real dependency (expo-modules-core)`,
);
// Gradle coordinates and CocoaPods names alike: com.google.mlkit, GoogleMLKit, MLKitBarcodeScanning.
const NATIVE_PATTERNS: ReadonlyArray<RegExp> = [
  /mlkit/i,
  /firebase/i,
  /com\.google\.android\.gms|play-services/i,
  /datatransport/i,
  /GoogleUtilities|RecaptchaInterop|AppCheck/,
  /googleServicesFile|google-services/i,
];
const NATIVE_FIXTURES = {
  denied: [
    'implementation "com.google.mlkit:barcode-scanning:17.3.0"',
    's.dependency "GoogleMLKit/BarcodeScanning"',
    "pod 'MLKitBarcodeScanning'",
    's.dependency "FirebaseMessaging"',
    'implementation "com.google.firebase:firebase-messaging"',
    'implementation "com.google.android.gms:play-services-base:18.5.0"',
    'implementation "com.google.android.datatransport:transport-runtime"',
    's.dependency "GoogleUtilities/Environment"',
    's.dependency "FirebaseAppCheckInterop"',
    "googleServicesFile: './google-services.json'",
  ],
  allowed: ['s.dependency "ExpoModulesCore"', 'implementation project(":expo-modules-core")'],
};
for (const text of NATIVE_FIXTURES.denied) {
  check(deniedBy(NATIVE_PATTERNS, text), `control: the native patterns catch ${text}`);
}
for (const text of NATIVE_FIXTURES.allowed) {
  check(!deniedBy(NATIVE_PATTERNS, text), `control: the native patterns pass ${text}`);
}
for (const pattern of NATIVE_PATTERNS) {
  const found = [...nativeText].filter(([, text]) => pattern.test(text)).map(([file]) => file);
  check(
    found.length === 0,
    `no native build file matches ${pattern}${found.length ? `: ${found.join(", ")}` : ""}`,
  );
}

if (failures.length > 0) {
  console.error(`outbound check failed: ${failures.length} problem(s)`);
  process.exit(1);
}
console.log("outbound check passed");
