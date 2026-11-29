import path from "node:path";

import { VARIANTS } from "../../app.config";
import { newestVersionDir } from "./check-16k";
import { androidHome, type Env, run } from "./process";

/**
 * The merged manifest of a built APK (`aapt2 dump xmltree`) must not declare
 * a VPN: the app reaches machines through the in-process mesh node
 * only, never VpnService, its bind permission or its intent filter (a
 * dependency's manifest could add one at merge time). Mesh Core needs
 * ACCESS_NETWORK_STATE for the network report, so it must be present.
 *
 * The app's own APKs (any variant) must also opt in to predictive back with
 * android:enableOnBackInvokedCallback="true" on <application>: absent, it is
 * off up to Android 15 (and on with targetSdk 36 on Android 16); "false" opts
 * out everywhere. Test APKs are not checked for it.
 */
export const FORBIDDEN = [
  "android.permission.BIND_VPN_SERVICE",
  "android.net.VpnService",
  "android.permission.CONTROL_VPN",
  "android.permission.CONTROL_ALWAYS_ON_VPN",
] as const;
export const REQUIRED_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
] as const;

/** Raw string attribute values (`A: …="value" (Raw: "value")`) in aapt2's xmltree output. */
export function manifestStrings(xmltree: string): string[] {
  const values: string[] = [];
  for (const match of xmltree.matchAll(/\(Raw: "([^"]*)"\)/g)) values.push(match[1]!);
  return values;
}

const APP_IDS: readonly string[] = Object.values(VARIANTS).map((variant) => variant.applicationId);

/** The `package` of the dumped manifest. */
export function manifestPackage(xmltree: string): string | undefined {
  return /^\s*A: package="([^"]*)"/m.exec(xmltree)?.[1];
}

/**
 * The value aapt2 prints for an android: attribute of <application>
 * (`true`, `false`, `@0x…`, or the raw string), or undefined when unset.
 */
export function applicationAttribute(xmltree: string, name: string): string | undefined {
  const lines = xmltree.split("\n");
  const start = lines.findIndex((line) => /^\s*E: application\b/.test(line));
  if (start < 0) return undefined;
  const depth = lines[start]!.search(/\S/);
  for (const line of lines.slice(start + 1)) {
    const indent = line.search(/\S/);
    if (indent <= depth || !line.trimStart().startsWith("A: ")) break;
    const match = new RegExp(`android:${name}\\(0x[0-9a-f]+\\)=(?:"([^"]*)"|(\\S+))`).exec(line);
    if (match) return match[1] ?? match[2];
  }
  return undefined;
}

/** Problems with one APK's merged manifest; empty when it is clean. */
export function assessManifest(xmltree: string): string[] {
  const strings = new Set(manifestStrings(xmltree));
  if (strings.size === 0) return ["the manifest dump has no attribute values"];
  const problems = FORBIDDEN.filter((value) => strings.has(value)).map(
    (value) => `declares ${value}`,
  );
  for (const permission of REQUIRED_PERMISSIONS) {
    if (!strings.has(permission)) problems.push(`does not request ${permission}`);
  }
  const packageName = manifestPackage(xmltree);
  if (packageName !== undefined && APP_IDS.includes(packageName)) {
    const predictiveBack = applicationAttribute(xmltree, "enableOnBackInvokedCallback");
    if (predictiveBack !== "true") {
      problems.push(
        `android:enableOnBackInvokedCallback is ${predictiveBack === undefined ? "absent" : `"${predictiveBack}"`}, not "true" (predictive back)`,
      );
    }
  }
  return problems;
}

export function main(argv: readonly string[], env: Env = process.env): number {
  if (argv.length === 0) {
    console.error("Usage: bun scripts/check-android-manifest.ts <apk>...");
    return 2;
  }
  const aapt2 = path.join(
    newestVersionDir(path.join(androidHome(env), "build-tools"), "build-tools"),
    "aapt2",
  );
  let failed = false;
  for (const apk of argv) {
    const dump = run(aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", apk]);
    const problems =
      dump.status === 0 ? assessManifest(dump.stdout) : [`aapt2 failed: ${dump.stderr.trim()}`];
    if (problems.length === 0) {
      console.log(
        `PASS ${apk}: no VPN service or permission; INTERNET and ACCESS_NETWORK_STATE${
          APP_IDS.includes(manifestPackage(dump.stdout) ?? "") ? "; predictive back on" : ""
        }`,
      );
    } else {
      failed = true;
      console.error(`FAIL ${apk}:\n  ${problems.join("\n  ")}`);
    }
  }
  return failed ? 1 : 0;
}
