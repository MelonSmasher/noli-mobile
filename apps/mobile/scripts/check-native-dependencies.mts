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
const DENIED_POD = /^(Firebase|GoogleUtilities|GoogleDataTransport|AppCheck|RecaptchaInterop)/;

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

/**
 * The Play services names the manifest may carry: expo-image-picker's disabled marker for the
 * photo picker backport (a service and its action), which asks Play services for the system
 * picker on Android 10 and older.
 */
const ALLOWED_GMS_NAMES = new Set([
  "com.google.android.gms.metadata.ModuleDependencies",
  "com.google.android.gms.metadata.MODULE_DEPENDENCIES",
]);

/** Every element with its `android:name`, from `aapt2 dump xmltree` output. */
export function manifestElements(
  xmltree: string,
): Array<{ readonly element: string; readonly name: string | null }> {
  const elements: Array<{ element: string; name: string | null }> = [];
  for (const line of xmltree.split("\n")) {
    const element = /^\s*E: ([\w-]+)/.exec(line);
    if (element) {
      elements.push({ element: element[1]!, name: null });
      continue;
    }
    const name =
      /^\s*A: (?:http:\/\/schemas\.android\.com\/apk\/res\/android:)?name\([^)]*\)="([^"]*)"/.exec(
        line,
      );
    const last = elements.at(-1);
    if (name && last && last.name === null) last.name = name[1]!;
  }
  return elements;
}

export function assessManifest(xmltree: string): string[] {
  const elements = manifestElements(xmltree);
  if (!elements.some((entry) => entry.element === "manifest")) {
    return ["the manifest dump has no manifest element"];
  }
  const problems: string[] = [];
  for (const { element, name } of elements) {
    if (name === null) continue;
    if (element.startsWith("uses-permission")) {
      if (!ALLOWED_PERMISSIONS.has(name) && !RECEIVER_PERMISSION.test(name)) {
        problems.push(`permission ${name} is not on the allowed list`);
      }
    }
    if (/com\.google\.(mlkit|firebase)/.test(name)) problems.push(`${element} ${name}`);
    if (name.startsWith("com.google.android.gms") && !ALLOWED_GMS_NAMES.has(name)) {
      problems.push(`${element} ${name}`);
    }
  }
  return problems;
}

/** Each resolved `group:name` in a Gradle dependency report whose group is denied. */
export function assessGradleDependencies(report: string): string[] {
  const coordinates = new Set<string>();
  for (const match of report.matchAll(/(?:^|[\s+\\|-])([\w.-]+):([\w.-]+)(?::[\w.+-]+)?/gm)) {
    const [, group, name] = match;
    if (DENIED_MAVEN_GROUPS.some((denied) => group === denied || group!.startsWith(`${denied}.`))) {
      coordinates.add(`${group}:${name}`);
    }
  }
  if (!/releaseRuntimeClasspath/.test(report)) {
    return ["the dependency report is not releaseRuntimeClasspath's"];
  }
  return [...coordinates].sort().map((coordinate) => `dependency ${coordinate}`);
}

/** Each denied pod in a Podfile.lock's PODS section. */
export function assessPodfileLock(lock: string): string[] {
  const pods = lock.split(/^DEPENDENCIES:/m)[0] ?? "";
  if (!pods.startsWith("PODS:")) return ["not a Podfile.lock"];
  const names = new Set(
    [...pods.matchAll(/^ {2,4}- "?([\w+/-]+)/gm)].map((match) => match[1]!.split("/")[0]!),
  );
  return [...names]
    .filter((name) => DENIED_POD.test(name))
    .sort()
    .map((name) => `pod ${name}`);
}

const USAGE = `usage: node apps/mobile/scripts/check-native-dependencies.mts android <manifest.txt> <dependencies.txt>
       node apps/mobile/scripts/check-native-dependencies.mts ios <Podfile.lock>`;

export function main(argv: ReadonlyArray<string>): number {
  const [platform, ...files] = argv;
  const read = (file: string) => NodeFS.readFileSync(file, "utf8");
  let problems: string[];
  if (platform === "android" && files.length === 2) {
    problems = [...assessManifest(read(files[0]!)), ...assessGradleDependencies(read(files[1]!))];
  } else if (platform === "ios" && files.length === 1) {
    problems = assessPodfileLock(read(files[0]!));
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
      : "PASS ios: no denied pod",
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
