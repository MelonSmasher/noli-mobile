/**
 * The native dependency gate (section 10.2 of PORT-PLAN.md): what a release build resolved and
 * merged. Reads `aapt2 dump xmltree --file AndroidManifest.xml <apk>` and `gradlew :app:dependencies
 * --configuration releaseRuntimeClasspath`, or the iOS Podfile.lock; usage is in USAGE below.
 */
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

/** Google's telemetry, ML and Play services families, refused in the Gradle dependency tree. */
const DENIED_MAVEN_GROUPS = [
  "com.google.mlkit",
  "com.google.firebase",
  "com.google.android.gms",
  "com.google.android.datatransport",
];

/** Pods that would bring Firebase, Google's utilities or App Check into the iOS app. */
const DENIED_POD =
  /^(Firebase|GoogleUtilities|GoogleDataTransport|GoogleAppMeasurement|GoogleMLKit|MLKit|AppCheck|RecaptchaInterop)/;

/** The release app's permissions; a library that adds one fails here until it is decided. */
export const ALLOWED_PERMISSIONS = new Set([
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.ACCESS_WIFI_STATE",
  "android.permission.CAMERA",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
  "android.permission.INTERNET",
  "android.permission.MODIFY_AUDIO_SETTINGS",
  "android.permission.RECORD_AUDIO",
  "android.permission.USE_BIOMETRIC",
  "android.permission.USE_FINGERPRINT",
  "android.permission.VIBRATE",
  "android.permission.WAKE_LOCK",
]);

/** AndroidX's own signature permission, named after each variant's package. */
const RECEIVER_PERMISSION =
  /^codes\.noli\.mobile(\.dev|\.preview)?\.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION$/;

const VPN_NAMES = new Set(["android.net.VpnService", "android.permission.BIND_VPN_SERVICE"]);

/** The elements the system reads a permission request from. */
const PERMISSION_ELEMENTS = new Set(["uses-permission", "uses-permission-sdk-23"]);

/** What Mesh Core needs: a build that loses one (a blocked permission, say) fails. */
const REQUIRED_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
];

/** Google's ML Kit, Firebase and datatransport: refused anywhere in the manifest. */
const DENIED_MANIFEST_NAME = /com\.google\.(mlkit|firebase|android\.datatransport)/;

/**
 * The only Play services names the manifest may carry: expo-image-picker's photo-picker backport
 * marker, a disabled service and its intent action, which asks Play services for the system
 * picker on Android 10 and older.
 */
const PICKER_MARKER = "com.google.android.gms.metadata.ModuleDependencies";
const PICKER_MARKER_ACTION = "com.google.android.gms.metadata.MODULE_DEPENDENCIES";

interface ManifestElement {
  readonly element: string;
  readonly parent: ManifestElement | null;
  readonly depth: number;
  /** Each attribute by its local name: a string's text, or aapt2's raw value otherwise. */
  readonly attributes: Map<
    string,
    { readonly text: string; readonly quoted: boolean; readonly android: boolean }
  >;
  /** Local names given twice (in two namespaces, say), which would hide one value. */
  readonly repeated: Set<string>;
}

const ANDROID_NAMESPACE = "http://schemas.android.com/apk/res/android";

/** The element tree of `aapt2 dump xmltree` output, nested by indentation. */
export function manifestElements(xmltree: string): {
  readonly elements: ManifestElement[];
  /** Lines this parser can't read, which a gate must not skip. */
  readonly unread: string[];
} {
  const elements: ManifestElement[] = [];
  const open: ManifestElement[] = [];
  const unread: string[] = [];
  for (const line of xmltree.split("\n")) {
    if (line.trim() === "") continue;
    const depth = line.length - line.trimStart().length;
    // The local name, after any namespace: the system matches elements by it.
    const element = /^\s*E: (?:\S+:)?([\w.-]+) \(line=\d+\)$/.exec(line);
    if (element) {
      while (open.length > 0 && open.at(-1)!.depth >= depth) open.pop();
      const node: ManifestElement = {
        element: element[1]!,
        parent: open.at(-1) ?? null,
        depth,
        attributes: new Map(),
        repeated: new Set(),
      };
      elements.push(node);
      open.push(node);
      continue;
    }
    // `A: [<namespace>:]<name>[(<id>)]=<value>`, the value whole: quoted with no quote inside
    // (then its Raw form), or bare. A value split over lines by a newline can't match both ends.
    const attribute =
      /^\s*A: (?:(\S+?):)?([A-Za-z_][\w.-]*)(?:\(0x[0-9a-fA-F]+\))?=(?:"([^"]*)"(?: \(Raw: "[^"]*"\))?|([^"\s]+))$/.exec(
        line,
      );
    if (attribute && open.length > 0) {
      const [, namespace, localName, quoted, bare] = attribute;
      const node = open.at(-1)!;
      if (node.attributes.has(localName!)) node.repeated.add(localName!);
      node.attributes.set(localName!, {
        text: quoted ?? bare!,
        quoted: quoted !== undefined,
        // Only the namespace's URI: a custom prefix can be declared to any string, "android" too.
        android: namespace === ANDROID_NAMESPACE,
      });
      continue;
    }
    // A namespace declaration is the only other line a release manifest's dump has.
    if (!/^\s*N: \S+=\S+ \(line=\d+\)$/.test(line)) unread.push(line.trim());
  }
  return { elements, unread };
}

/** An attribute in the android namespace, the only one the system reads. */
const androidValue = (node: ManifestElement, name: string) => {
  const value = node.attributes.get(name);
  return value?.android === true ? value.text : undefined;
};

/** The picker marker as expo-image-picker declares it: a disabled service, or its action. */
function isPickerMarker(node: ManifestElement): boolean {
  if (node.element === "service" && androidValue(node, "name") === PICKER_MARKER) {
    return androidValue(node, "enabled") === "false";
  }
  return (
    node.element === "action" &&
    androidValue(node, "name") === PICKER_MARKER_ACTION &&
    node.parent?.element === "intent-filter" &&
    node.parent.parent !== null &&
    isPickerMarker(node.parent.parent)
  );
}

export function assessManifest(xmltree: string): string[] {
  const { elements, unread } = manifestElements(xmltree);
  if (!elements.some((entry) => entry.element === "manifest")) {
    return ["the manifest dump has no manifest element"];
  }
  if (unread.length > 0) {
    return unread.map((line) => `the manifest dump has a line this gate can't read: ${line}`);
  }
  // Also a control: if these aren't read, the dump wasn't understood.
  const problems: string[] = REQUIRED_PERMISSIONS.filter(
    (permission) =>
      !elements.some(
        (node) =>
          PERMISSION_ELEMENTS.has(node.element) && androidValue(node, "name") === permission,
      ),
  ).map((permission) => `the manifest lacks ${permission}, which Mesh Core needs`);
  for (const node of elements) {
    const name = node.attributes.get("name");
    for (const repeated of node.repeated) {
      problems.push(`${node.element} gives ${repeated} twice, which would hide one of them`);
    }
    // A name or permission given by reference is resolved only on the phone: refuse it unread.
    for (const attribute of ["name", "permission"]) {
      const value = node.attributes.get(attribute);
      if (value !== undefined && !value.quoted && !node.element.startsWith("uses-permission")) {
        problems.push(`${node.element} ${attribute} is a reference, not text: ${value.text}`);
      }
    }
    if (node.element.startsWith("uses-permission")) {
      if (name === undefined || !name.quoted) {
        problems.push(`${node.element} with an unreadable name: ${name?.text ?? "none"}`);
      } else if (!ALLOWED_PERMISSIONS.has(name.text) && !RECEIVER_PERMISSION.test(name.text)) {
        problems.push(`permission ${name.text} is not on the allowed list`);
      }
    }
    for (const [attribute, value] of node.attributes) {
      if (!value.quoted) continue;
      const label = `${node.element} ${attribute}="${value.text}"`;
      // Mesh Core runs without a system VPN: nothing may offer or bind a VPN service.
      if (VPN_NAMES.has(value.text)) problems.push(`${label}: a VPN service`);
      else if (DENIED_MANIFEST_NAME.test(value.text)) problems.push(label);
      else if (
        value.text.includes("com.google.android.gms") &&
        !(attribute === "name" && isPickerMarker(node))
      ) {
        problems.push(label);
      }
    }
  }
  return problems;
}

/** Each resolved `group:name` in a Gradle dependency report whose group is denied. */
export function assessGradleDependencies(report: string): string[] {
  const coordinates = new Set<string>();
  // A `(c)` line is a version constraint, not a resolved dependency.
  const resolved = report
    .split("\n")
    .filter((line) => !/\(c\)\s*$/.test(line))
    .join("\n");
  for (const match of resolved.matchAll(/(?:^|[\s+\\|-])([\w.-]+):([\w.-]+)(?::[\w.+-]+)?/gm)) {
    const [, group, name] = match;
    if (DENIED_MAVEN_GROUPS.some((denied) => group === denied || group!.startsWith(`${denied}.`))) {
      coordinates.add(`${group}:${name}`);
    }
  }
  if (!/releaseRuntimeClasspath/.test(report)) {
    return ["the dependency report is not releaseRuntimeClasspath's"];
  }
  // A control: React Native itself must be read, or the report wasn't understood.
  if (!/com\.facebook\.react:react-android/.test(resolved)) {
    return ["control: React Native was not read from the dependency report"];
  }
  return [...coordinates].sort().map((coordinate) => `dependency ${coordinate}`);
}

/** Swift packages and products from Google's Firebase, App Check, ML Kit or measurement families. */
const DENIED_SWIFT_PACKAGE =
  /firebase|GoogleUtilities|GoogleAppMeasurement|GoogleDataTransport|app-?check|mlkit|recaptcha/i;

/** Each denied Swift package, remote or local, an Xcode project names; a Podfile.lock never lists them. */
export function assessSwiftPackages(pbxproj: string): string[] {
  if (!pbxproj.startsWith("// !$*UTF8*$!")) return ["not an Xcode project file"];
  // A remote package's URL, a local one's path, or a product's name, its key quoted or not;
  // comments go first, and every key must be read as a whole assignment.
  const project = pbxproj.replace(/\/\*[\s\S]*?\*\//g, "");
  const keys = [...project.matchAll(/\b(?:repositoryURL|relativePath|productName)\b/g)].length;
  const values = [
    ...project.matchAll(
      /(?<![\w"])"?\b(?:repositoryURL|relativePath|productName)\b"?\s*=\s*(?:"([^"]*)"|([^";\s]+))\s*;/g,
    ),
  ].map((match) => match[1] ?? match[2]!);
  if (values.length !== keys) return ["a Swift package entry this gate can't read"];
  return values
    .filter((value) => DENIED_SWIFT_PACKAGE.test(value))
    .map((value) => `Swift package ${value}`);
}

/** Each denied pod in a Podfile.lock's PODS section. */
export function assessPodfileLock(lock: string): string[] {
  const pods = lock.split(/^DEPENDENCIES:/m)[0] ?? "";
  if (!pods.startsWith("PODS:")) return ["not a Podfile.lock"];
  const names = new Set(
    [...pods.matchAll(/^ {2,4}- ["']?([\w+/-]+)/gm)].map((match) => match[1]!.split("/")[0]!),
  );
  // A control: Expo's own module pod must be read, or the lock wasn't understood.
  if (!names.has("ExpoModulesCore")) return ["control: ExpoModulesCore was not read from the lock"];
  return [...names]
    .filter((name) => DENIED_POD.test(name))
    .sort()
    .map((name) => `pod ${name}`);
}

const USAGE = `usage: node apps/mobile/scripts/check-native-dependencies.mts android <manifest.txt> <dependencies.txt>
       node apps/mobile/scripts/check-native-dependencies.mts ios <Podfile.lock> [project.pbxproj...]`;

export function main(argv: ReadonlyArray<string>): number {
  const [platform, ...files] = argv;
  const read = (file: string) => NodeFS.readFileSync(file, "utf8");
  let problems: string[];
  if (platform === "android" && files.length === 2) {
    problems = [...assessManifest(read(files[0]!)), ...assessGradleDependencies(read(files[1]!))];
  } else if (platform === "ios" && files.length >= 1) {
    problems = [
      ...assessPodfileLock(read(files[0]!)),
      ...files.slice(1).flatMap((file) => assessSwiftPackages(read(file))),
    ];
  } else {
    console.error(USAGE);
    return 2;
  }
  if (problems.length > 0) {
    console.error(`FAIL ${platform}:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  console.log(
    platform === "android"
      ? "PASS android: no denied native dependency or manifest name, and only allowed permissions"
      : "PASS ios: no denied pod or Swift package",
  );
  return 0;
}

// Run as a script (paths compared through symlinks, such as macOS's /tmp).
if (
  process.argv[1] !== undefined &&
  NodeFS.realpathSync(process.argv[1]) ===
    NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
) {
  process.exitCode = main(process.argv.slice(2));
}
