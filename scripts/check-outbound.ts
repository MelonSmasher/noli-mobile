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

import { readAllowlist } from "./lib/outbound-allowlist.ts";
import { hostMatches, OPEN_VSX_HOSTS, RADIO_HOSTS } from "./lib/outbound-hosts.ts";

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

function manifestPackageNames(text: string): string[] {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap(
    (field) => Object.keys((manifest[field] as Record<string, string> | undefined) ?? {}),
  );
}

// Every `name@version` the lockfile and the workspace files mention, catalogs and patches too.
function lockedPackageNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /(?:^|[\s'"/])((?:@[\w.-]+\/)?[\w.-]+)@(?:\d|npm:|catalog:)/gm,
  )) {
    names.add(match[1]!);
  }
  for (const match of text.matchAll(/^\s+['"]?((?:@[\w.-]+\/)?[\w.-]+)['"]?:\s/gm)) {
    names.add(match[1]!);
  }
  return [...names];
}

// The root's, the app's and every native module's: a module can declare a dependency too.
const manifests = tracked("package.json", `${APP}/package.json`, `${APP}/modules/*/package.json`);
const lockfiles = tracked("pnpm-lock.yaml", "pnpm-workspace.yaml", "pnpm-workspace.mobile.yaml");
// Every denied family must be found in a planted manifest and a planted lockfile, and the
// near-matches must pass, before the real search counts.
const PACKAGE_FIXTURES = {
  manifest: JSON.stringify({
    dependencies: {
      "@clerk/clerk-expo": "2.0.0",
      "expo-updates": "1.0.0",
      "expo-observe": "1.0.0",
      "expo-notifications": "1.0.0",
      firebase: "11.0.0",
      "posthog-react-native": "4.0.0",
    },
    devDependencies: { "@sentry/react-native": "6.0.0" },
    optionalDependencies: { "@react-native-firebase/app": "21.0.0" },
  }),
  lockfile: [
    "importers:",
    "  apps/mobile:",
    "    dependencies:",
    "      '@clerk/clerk-expo':",
    "        specifier: 2.0.0",
    "packages:",
    "  expo-updates@1.0.0:",
    "  expo-observe@1.0.0:",
    "  expo-notifications@1.0.0:",
    "  '@firebase/messaging@0.12.0':",
    "  '@sentry/react-native@6.0.0':",
    "  posthog-react-native@4.0.0:",
    "  '@react-native-firebase/app@21.0.0':",
  ].join("\n"),
  allowed: ["expo-updates-interface", "expo", "expo-notification-shade"],
};
const plantedNames = {
  manifest: manifestPackageNames(PACKAGE_FIXTURES.manifest),
  lockfile: lockedPackageNames(PACKAGE_FIXTURES.lockfile),
};
for (const [label, denied] of DENIED_PACKAGES) {
  for (const [kind, names] of Object.entries(plantedNames)) {
    check(names.some(denied), `control: the package check finds ${label} in a planted ${kind}`);
  }
}
for (const name of PACKAGE_FIXTURES.allowed) {
  check(
    !DENIED_PACKAGES.some(([, denied]) => denied(name)),
    `control: the package check passes ${name}`,
  );
}

const packageNames = new Set([
  ...manifests.map(read).flatMap(manifestPackageNames),
  ...lockfiles.map(read).flatMap(lockedPackageNames),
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

// App source. "relay" alone also names the MCP app's message relay, so the pattern is every other
// identifier with "relay" in it; "axiom" alone also names an MCP server in an example, so it is the host.
// The app's own files and the patches applied to its dependencies.
const SOURCE = [...tracked(APP), ...tracked("patches")].filter((file) =>
  /\.(?:[cm]?[jt]sx?|json|kt|swift|mm?|java|c|cc|cpp|hpp|h|inc|xml|plist|entitlements|html|css|sh|rb|cmake|gradle|kts|podspec|patch)$|(?:\/CMakeLists\.txt|\/Podfile)$/.test(
    file,
  ),
);
// Exact strings a file may hold although they name a denied host or library. The composer
// recognises a copied thread link by its prefix and loads nothing; a plugin removing a manifest
// entry has to name it.
const RECOGNISE_THREAD_LINK = 'text.contains("https://app.noli.codes/threads/")';
const COMPOSER_SWIFT = `${APP}/modules/noli-composer-editor/ios/NoliComposerEditorModule.swift`;
const ALLOWED_STRINGS = new Map<string, ReadonlyArray<string>>([
  [COMPOSER_SWIFT, [RECOGNISE_THREAD_LINK]],
  [
    `${APP}/modules/noli-composer-editor/android/src/main/java/expo/modules/nolicomposereditor/NoliComposerEditorModule.kt`,
    [RECOGNISE_THREAD_LINK],
  ],
  [
    `${APP}/src/lib/composerContextClipboard.test.ts`,
    ['"https://app.noli.codes/threads/destination/local-thread"'],
  ],
  [`${APP}/plugins/withoutCameraDocumentScanner.cjs`, ["com.google.mlkit.vision.DEPENDENCIES"]],
  // An earlier build's stored preferences still name upstream's removed opt-outs; loading drops them.
  [
    `${APP}/src/state/preferences.test.ts`,
    ["crashReportsEnabled: false,", "connectionTracesEnabled: false,"],
  ],
]);
const withoutAllowed = (file: string, text: string) =>
  (ALLOWED_STRINGS.get(file) ?? []).reduce((rest, allowed) => rest.replaceAll(allowed, ""), text);

/** A denied pattern and the forms it alone must catch, so dropping it fails the gate. */
type Denied = readonly [pattern: RegExp, planted: ReadonlyArray<string>];

// Each pattern must catch its own planted forms, and every pattern must pass the allowed ones,
// before the search counts.
function checkPatterns(
  kind: string,
  denied: ReadonlyArray<Denied>,
  allowed: ReadonlyArray<string>,
  prepare: (text: string) => string = (text) => text,
): void {
  for (const [pattern, planted] of denied) {
    for (const text of planted) {
      check(pattern.test(prepare(text)), `control: ${pattern} catches ${kind} ${text}`);
    }
  }
  for (const text of allowed) {
    check(
      !denied.some(([pattern]) => pattern.test(prepare(text))),
      `control: the ${kind} patterns pass ${text}`,
    );
  }
}

const SOURCE_DENIED: ReadonlyArray<Denied> = [
  [/t3\.codes/i, ["https://t3.codes", "https://app.t3.codes/pair"]],
  [/axiom\.co\b/i, ["https://api.axiom.co/v1/traces"]],
  [/u\.expo\.dev/i, ["https://u.expo.dev/project"]],
  // The rename turns every T3 host into a noli.codes one, so the whole domain is denied.
  [
    /noli\.codes/i,
    [
      "https://noli.codes",
      "https://app.noli.codes/pair?host=x",
      "wss://relay.noli.codes/v1",
      // The thread-link prefix outside the composer's recognition, or loaded in the composer.
      'fetch("https://app.noli.codes/threads/123")',
      `${RECOGNISE_THREAD_LINK} && fetch("https://app.noli.codes/threads/1")`,
    ],
  ],
  // Any identifier naming a relay, except the MCP app's message relay and plain prose.
  [
    /\b(?!(?:relay|relays|relayed|relaying|Relay|Relays|Relaying|mcpAppRelayDocument|runRelay|relaySecret)\b)\w*(?:[Rr]elay|RELAY)\w*/,
    [
      "managedRelay",
      "NOLI_RELAY_URL",
      "relayUrl",
      "RelayTracing",
      "relayTokenProvider",
      "registerDeviceWithRelay",
      "relayManagedEnvironmentIds",
      "RelayManagedEndpointProviderKind",
      "AuthRelayWriteScope",
    ],
  ],
  [/clerk/i, ["useClerk()", "@clerk/clerk-expo", "ClerkProvider"]],
  // The app sends no crash reports, traces or analytics, so it has no setting to opt out of them:
  // upstream's were left in the preferences with nothing reading them, and read as if it did.
  [
    /(?:crash_?report(?:s|ing)?|connection_?traces?|telemetry|analytics|diagnostics|usage_?(?:data|stats))_?(?:enabled|disabled|allowed|opt(?:ed)?_?(?:out|in)|consent)\b/i,
    [
      "crashReportsEnabled",
      "connectionTracesEnabled",
      "telemetryEnabled",
      "analyticsOptOut",
      "CRASH_REPORTS_ENABLED",
      "isCrashReportingEnabled",
      "setTelemetryOptedOut",
      "usageDataAllowed",
    ],
  ],
];
checkPatterns(
  "source",
  SOURCE_DENIED,
  [
    RECOGNISE_THREAD_LINK,
    "mcpAppRelayDocument",
    "relaySecret",
    "runRelay",
    "the message relay relays what it relayed",
    "DisclosureLayout",
    "crashReportsLabel",
    "diagnosticsPanel",
  ],
  (text) => withoutAllowed(COMPOSER_SWIFT, text),
);

const sourceText = new Map(SOURCE.map((file) => [file, withoutAllowed(file, read(file))]));
const sourceHits = (pattern: RegExp) =>
  [...sourceText].filter(([, text]) => pattern.test(text)).map(([file]) => file);
check(
  sourceHits(/PlatformConnectionSource/).length > 0,
  `control: the source search reads ${SOURCE.length} files and finds a symbol that exists (PlatformConnectionSource)`,
);
for (const [pattern] of SOURCE_DENIED) {
  const found = sourceHits(pattern);
  check(
    found.length === 0,
    `no app source matches ${pattern}${found.length ? `: ${found.slice(0, 3).join(", ")}` : ""}`,
  );
}

// Native build files. The native dependency gate resolves the real graph at promotion; this
// catches a declaration on every pull request.
const NATIVE = [...tracked(APP), ...tracked("patches")].filter((file) =>
  /(?:\.gradle(?:\.kts)?|\.toml|\.properties|\.pro|\.podspec|Podfile|AndroidManifest\.xml|app\.config\.ts|plugins?\/.+\.[cm]?[jt]s|app\.plugin\.[cm]?[jt]s|\.patch)$/.test(
    file,
  ),
);
const nativeText = new Map(NATIVE.map((file) => [file, withoutAllowed(file, read(file))]));
check(
  [...nativeText.values()].some((text) => text.includes("expo-modules-core")),
  `control: ${NATIVE.length} native build files read, and they name a real dependency (expo-modules-core)`,
);
// Gradle coordinates and CocoaPods names alike: com.google.mlkit, GoogleMLKit, MLKitBarcodeScanning.
const NATIVE_DENIED: ReadonlyArray<Denied> = [
  [
    /mlkit/i,
    [
      'implementation "com.google.mlkit:barcode-scanning:17.3.0"',
      's.dependency "GoogleMLKit/BarcodeScanning"',
      "pod 'MLKitBarcodeScanning'",
    ],
  ],
  [
    /firebase/i,
    ['s.dependency "FirebaseMessaging"', 'implementation "com.google.firebase:firebase-messaging"'],
  ],
  [
    /com\.google\.android\.gms|play-services/i,
    ['implementation "com.google.android.gms:play-services-base:18.5.0"'],
  ],
  [/datatransport/i, ['implementation "com.google.android.datatransport:transport-runtime"']],
  [
    /GoogleUtilities|RecaptchaInterop|AppCheck/,
    ['s.dependency "GoogleUtilities/Environment"', 's.dependency "AppCheckCore"'],
  ],
  [/googleServicesFile|google-services/i, ["googleServicesFile: './google-services.json'"]],
];
checkPatterns("native", NATIVE_DENIED, [
  's.dependency "ExpoModulesCore"',
  'implementation project(":expo-modules-core")',
]);
for (const [pattern] of NATIVE_DENIED) {
  const found = [...nativeText].filter(([, text]) => pattern.test(text)).map(([file]) => file);
  check(
    found.length === 0,
    `no native build file matches ${pattern}${found.length ? `: ${found.join(", ")}` : ""}`,
  );
}

// Settings that keep ML Kit and Play services out without declaring anything: expo-camera's
// barcode scanner off, its document scanner off, and the library built from source, since the
// prebuilt one brings both scanners' dependencies whatever its settings say.
const appConfig = read(`${APP}/app.config.ts`);
const cameraConfig = /"expo-camera",\s*\{([^}]*)\}/.exec(appConfig)?.[1] ?? "";
check(
  /\bbarcodeScannerEnabled:\s*false\b/.test(cameraConfig),
  "expo-camera's plugin keeps barcodeScannerEnabled: false",
);
check(
  appConfig.includes('"./plugins/withoutCameraDocumentScanner.cjs"'),
  "app.config.ts applies withoutCameraDocumentScanner",
);
const autolinking = (
  JSON.parse(read(`${APP}/package.json`)) as {
    expo?: { autolinking?: { buildFromSource?: ReadonlyArray<string> } };
  }
).expo?.autolinking;
check(
  autolinking?.buildFromSource?.includes("expo-camera") === true,
  "expo-camera is built from source (expo.autolinking.buildFromSource)",
);

// Radio's destinations (scripts/lib/outbound-hosts.ts): its shipped code names no others.
const RADIO_CODE = tracked(`${APP}/src/features/radio`, `${APP}/modules/noli-radio`).filter(
  (file) =>
    /\.(?:[cm]?[jt]sx?|kt|swift|xml|gradle|podspec)$/.test(file) &&
    !/(?:\.test\.[jt]sx?|\.test-support\.ts|\/__fixtures__\/|\/Tests\/|\/androidTest\/)/.test(file),
);
// Any web or socket URL past any user@ (which never crosses a slash, backslash, ? or #), and a
// quoted protocol-relative one with a dotted or IPv6 host ("//host.example/x"; not a "//" comment,
// nor a dotless "//localhost:8080"). In XML only, namespace declarations are left out: they name a
// schema, not a destination.
const webHosts = (text: string, xml = false) =>
  [
    ...(xml ? text.replace(/\bxmlns(?::[\w-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/g, "") : text).matchAll(
      /(?:\b(?:https?|wss?):\/\/(?:[^\s/\\?#@"'`]+@)?|["'`]\/\/(?:[^\s/\\?#@"'`]+@)?(?=[a-z0-9-]+\.|\[))(\[[0-9a-f:.]+\]|[a-z0-9*][a-z0-9.*-]*)/gi,
    ),
  ].map((match) => match[1]!.toLowerCase());
check(
  webHosts(
    'fetch("http://a.example/x"); new WebSocket("wss://b.example/s"); "ws://c.example"; src="//d.example/x"; "https://user@e.example"; "https://stream.nightride.fm@f.example/x"; "http://[::1]:8080/"; "https://g.example"; "https://h.example?x=@stream.nightride.fm"; "https://j.example#@stream.nightride.fm"; "https://k.example\\\\@stream.nightride.fm"; "//stream.nightride.fm@i.example/x"; "//[::2]/x"',
  ).join() ===
    "a.example,b.example,c.example,d.example,e.example,f.example,[::1],g.example,h.example,j.example,k.example,i.example,[::2]" &&
    webHosts(
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools='http://schemas.android.com/tools'>`,
      true,
    ).length === 0 &&
    webHosts('foo("x")//note; "//*[@id]"').length === 0 &&
    webHosts('const xmlns = "wss://planted.example"').join() === "planted.example",
  "control: http, https, ws, wss, IPv6 and protocol-relative URLs are read as destinations, past any user@; an XML namespace, a comment or an XPath is not; code's own xmlns is",
);
const radioHostAllowed = (host: string) =>
  RADIO_HOSTS.some((allowed) => hostMatches(allowed, host));
check(
  webHosts('fetch("https://de1.api.radio-browser.info/json")').every(radioHostAllowed) &&
    !webHosts('fetch("https://planted.example/stream")').every(radioHostAllowed),
  "control: the radio host list passes a listed host and catches a planted one",
);
check(
  RADIO_CODE.some((file) => read(file).includes("https://stream.nightride.fm/")),
  `control: ${RADIO_CODE.length} radio files read, and they name a real station host (stream.nightride.fm)`,
);
const unlistedRadioHosts = RADIO_CODE.flatMap((file) =>
  webHosts(read(file), file.endsWith(".xml"))
    .filter((host) => !radioHostAllowed(host))
    .map((host) => `${file}: ${host}`),
);
check(
  unlistedRadioHosts.length === 0,
  `radio code names only the hosts listed for it, over any scheme${unlistedRadioHosts.length ? `: ${unlistedRadioHosts.slice(0, 5).join(", ")}` : ""}`,
);

// Open VSX's destinations (scripts/lib/outbound-hosts.ts): its code names no others.
const OPEN_VSX_CODE = tracked(`${APP}/src/features/settings/appearance/openvsx`).filter(
  (file) => /\.[cm]?[jt]sx?$/.test(file) && !/(?:\.test\.[jt]sx?|\.test-support\.ts)$/.test(file),
);
const openVsxHostAllowed = (host: string) => OPEN_VSX_HOSTS.includes(host);
check(
  webHosts('fetch("https://openvsx.eclipsecontent.org/acme/x.vsix")').every(openVsxHostAllowed) &&
    !webHosts('fetch("https://open-vsx.org.planted.example/x")').every(openVsxHostAllowed),
  "control: the Open VSX host list passes a listed host and catches a planted one",
);
check(
  OPEN_VSX_CODE.some((file) => read(file).includes("https://open-vsx.org/")),
  `control: ${OPEN_VSX_CODE.length} Open VSX files read, and they name its API host (https://open-vsx.org/)`,
);
// A quoted host without a scheme is a destination too, if it ends in a country code (bar common
// file extensions) or a suffix below. Not seen, so review still counts: rarer suffixes, the
// excluded codes (.so, .md, .rs, .py), regex-written hosts.
const GENERIC_SUFFIXES =
  "com|org|net|edu|gov|info|biz|dev|app|codes|xyz|cloud|tech|site|online|store|page|link|" +
  "example|test|invalid|localhost|website|space|live|digital|network|systems|software|run|sh";
// A leading dot (a suffix allow-list) allows every subdomain, so it reads as `*.host`; a port,
// path, query, fragment or interpolation may follow.
const BARE_HOST = new RegExp(
  `["'\`](\\.?)((?:[a-z0-9-]+\\.)+(?:(?!(?:js|ts|md|py|rb|go|rs|kt|gz|xz|db|so|mm)["'\`])[a-z]{2}|${GENERIC_SUFFIXES}))(?=[:/?#$\\s"'\`])`,
  "gi",
);
const bareHosts = (text: string) =>
  [...text.matchAll(BARE_HOST)].map((match) => `${match[1] ? "*." : ""}${match[2]!.toLowerCase()}`);
check(
  bareHosts(
    'const HOSTS = ["open-vsx.org", "planted.xyz", "planted.ai", "planted.co.uk", ".planted.example", "planted.example/x", "planted.example:8443", "planted.example?q=1", `planted.example${path}`];',
  ).join() ===
    "open-vsx.org,planted.xyz,planted.ai,planted.co.uk,*.planted.example,planted.example,planted.example,planted.example,planted.example" &&
    bareHosts(
      'read("package.json"); read("a.ts"); "1.0.0"; colors["editor.background"]; "x.vsixmanifest"',
    ).length === 0,
  "control: a bare host name on a recognised suffix is read as a destination, and a file name, version or colour key is not",
);
check(
  OPEN_VSX_CODE.some((file) => bareHosts(read(file)).includes("openvsx.eclipsecontent.org")),
  "control: the Open VSX code's bare redirect host (openvsx.eclipsecontent.org) is read",
);
const unlistedOpenVsxHosts = OPEN_VSX_CODE.flatMap((file) =>
  [...webHosts(read(file)), ...bareHosts(read(file))]
    .filter((host) => !openVsxHostAllowed(host))
    .map((host) => `${file}: ${host}`),
);
check(
  unlistedOpenVsxHosts.length === 0,
  `Open VSX code names only the hosts listed for it, with or without a scheme${unlistedOpenVsxHosts.length ? `: ${unlistedOpenVsxHosts.slice(0, 5).join(", ")}` : ""}`,
);

// And the other way: every listed host is still named in its feature's code, so none lingers.
// Whole host names, as the checks above read them: `stream.nightride.fm` doesn't name `nightride.fm`.
// A `*.suffix` entry is still named by the suffix itself or any host below it.
const stillNamed = (hosts: ReadonlyArray<string>, code: string) => {
  const named = new Set([...webHosts(code), ...bareHosts(code)]);
  return hosts.filter(
    (host) =>
      ![...named].some(
        (name) => hostMatches(host, name) || (host.startsWith("*.") && name === host.slice(2)),
      ),
  );
};
check(
  stillNamed(
    ["nightride.fm", "stream.nightride.fm"],
    'fetch("https://stream.nightride.fm/")',
  ).join() === "nightride.fm",
  "control: the stale-host check catches a listed host the code no longer names, even inside a longer one",
);
const staleHosts = [
  ...stillNamed(RADIO_HOSTS, RADIO_CODE.map(read).join("\n")),
  ...stillNamed(OPEN_VSX_HOSTS, OPEN_VSX_CODE.map(read).join("\n")),
];
check(
  staleHosts.length === 0,
  `every host in RADIO_HOSTS and OPEN_VSX_HOSTS is still named in its code${staleHosts.length ? `: ${staleHosts.join(", ")}` : ""}`,
);

// The dynamic gate's allowlist (apps/mobile/e2e/android-outbound) keeps the gate's policy, and its
// radio and openvsx phases list exactly the hosts above the app contacts, so they can't drift.
const ALLOWLIST = ".noli-port/outbound-allowed.json";
const allowlistText = read(ALLOWLIST);
const planted = JSON.parse(allowlistText) as { hosts: Array<Record<string, unknown>> };
planted.hosts.push({ phase: "radio", name: "planted.example", transport: ["tcp"], why: "planted" });
check(
  readAllowlist(JSON.stringify(planted)).problems.some((problem) =>
    problem.includes("planted.example"),
  ),
  "control: the allowlist check catches a radio host the code doesn't list",
);
const merged = JSON.parse(allowlistText) as { phases: Array<Record<string, unknown>> };
const radioAt = merged.phases.findIndex((phase) => phase.phase === "radio");
merged.phases.splice(radioAt, 2, { ...merged.phases[radioAt], phase: "radio,openvsx" });
check(
  readAllowlist(JSON.stringify(merged)).problems.some((problem) =>
    problem.startsWith("its phases are"),
  ),
  "control: the allowlist check catches two phases merged into one named radio,openvsx",
);
const widened = JSON.parse(allowlistText) as { reviewed: Array<Record<string, unknown>> };
widened.reviewed.push({ name: "beacon.example", why: "planted", reviewed: "2026-12-20" });
check(
  readAllowlist(JSON.stringify(widened)).problems.some((problem) =>
    problem.includes("beacon.example"),
  ),
  "control: the allowlist check catches a reviewed lookup the gate doesn't pin",
);
const swapped = JSON.parse(allowlistText) as { reviewed: Array<Record<string, unknown>> };
swapped.reviewed[0] = { ...swapped.reviewed[0], name: "beacon.example" };
check(
  readAllowlist(JSON.stringify(swapped)).problems.some((problem) =>
    problem.includes("beacon.example"),
  ),
  "control: the allowlist check catches a reviewed lookup swapped for one the gate doesn't pin",
);
const misdated = JSON.parse(allowlistText) as { reviewed: Array<Record<string, unknown>> };
misdated.reviewed[0] = { ...misdated.reviewed[0], reviewed: "2026-13-45" };
check(
  readAllowlist(JSON.stringify(misdated)).problems.some((problem) =>
    problem.startsWith("reviewed lookup 0"),
  ),
  "control: the allowlist check catches a reviewed lookup with no real date",
);
const allowlistProblems = readAllowlist(allowlistText).problems;
check(
  allowlistProblems.length === 0,
  `${ALLOWLIST} keeps the gate's policy (scripts/lib/outbound-allowlist.ts), its radio and openvsx phases listing RADIO_CONTACTED_HOSTS and OPEN_VSX_HOSTS${allowlistProblems.length ? `: ${allowlistProblems.slice(0, 5).join("; ")}` : ""}`,
);

if (failures.length > 0) {
  console.error(`outbound check failed: ${failures.length} problem(s)`);
  process.exit(1);
}
console.log("outbound check passed");
