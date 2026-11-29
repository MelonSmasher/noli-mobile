import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { ZipFile } from "./check-16k";

/**
 * Mesh Core's link rule (its mobile manifest's `link.single_go_runtime`):
 * an app contains exactly one Go runtime, Mesh Core's. libtailscale,
 * TailscaleKit, gomobile or any other Go library next to it would start a
 * second runtime in the process.
 *
 * Every Go binary since Go 1.13 (executables, c-shared and c-archive builds,
 * and so every image they are linked into) carries one build-info blob that
 * starts with this magic; stripping does not remove it.
 */
export const GO_BUILDINFO_MAGIC = Buffer.from("\xff Go buildinf:", "latin1");

/** The one Android library allowed to carry it (iOS links Mesh Core into the executable). */
export const MESH_CORE_LIBRARY = "libnolimesh.so";

export function countGoRuntimes(bytes: Buffer): number {
  let count = 0;
  for (
    let offset = bytes.indexOf(GO_BUILDINFO_MAGIC);
    offset !== -1;
    offset = bytes.indexOf(GO_BUILDINFO_MAGIC, offset + 1)
  ) {
    count += 1;
  }
  return count;
}

export interface BinaryCount {
  /** APK entry (`lib/<abi>/<name>.so`) or path inside the .app bundle. */
  readonly name: string;
  readonly goRuntimes: number;
}

/**
 * APK: per ABI, exactly one native library carries a Go runtime, it carries
 * one, and it is Mesh Core's. Returns the problems found (empty when clean).
 */
export function assessApk(counts: readonly BinaryCount[]): string[] {
  const problems: string[] = [];
  const byAbi = new Map<string, BinaryCount[]>();
  for (const count of counts) {
    const match = /^lib\/([^/]+)\/([^/]+\.so)$/.exec(count.name);
    if (!match) {
      if (count.goRuntimes > 0) problems.push(`${count.name}: a Go runtime outside lib/<abi>/`);
      continue;
    }
    const abi = match[1]!;
    byAbi.set(abi, [...(byAbi.get(abi) ?? []), count]);
  }
  if (byAbi.size === 0) problems.push("no native libraries: Mesh Core is not packaged");
  for (const [abi, libraries] of byAbi) {
    const withGo = libraries.filter((library) => library.goRuntimes > 0);
    const names = withGo.map((library) => path.posix.basename(library.name));
    if (withGo.length === 0) {
      problems.push(`${abi}: no Go runtime: ${MESH_CORE_LIBRARY} is missing`);
    } else if (withGo.length > 1 || names[0] !== MESH_CORE_LIBRARY) {
      problems.push(
        `${abi}: Go runtimes in ${names.join(", ")}; only ${MESH_CORE_LIBRARY} may have one`,
      );
    } else if (withGo[0]!.goRuntimes !== 1) {
      problems.push(`${abi}: ${names[0]} carries ${withGo[0]!.goRuntimes} Go runtimes`);
    }
  }
  return problems;
}

/**
 * iOS app bundle: Mesh Core is a static c-archive, so the one Go runtime is
 * in the app executable and nowhere else (no framework, dylib or extension).
 */
export function assessIosApp(executable: string, counts: readonly BinaryCount[]): string[] {
  const total = counts.reduce((sum, count) => sum + count.goRuntimes, 0);
  const main = counts.find((count) => count.name === executable);
  const problems = counts
    .filter((count) => count.name !== executable && count.goRuntimes > 0)
    .map((count) => `${count.name}: a second Go runtime outside the app executable`);
  if (!main || main.goRuntimes === 0)
    problems.push(`${executable}: Mesh Core's Go runtime is not linked`);
  else if (main.goRuntimes > 1)
    problems.push(`${executable}: ${main.goRuntimes} Go runtimes linked`);
  if (problems.length === 0 && total !== 1) problems.push(`${total} Go runtimes in the bundle`);
  return problems;
}

export function countApk(apk: string): BinaryCount[] {
  const zip = new ZipFile(apk);
  try {
    return zip.entries
      .filter((entry) => entry.name.endsWith(".so") || entry.name.endsWith(".dex"))
      .map((entry) => ({ name: entry.name, goRuntimes: countGoRuntimes(zip.read(entry)) }));
  } finally {
    zip.close();
  }
}

/** Every regular file of a Mach-O kind (by magic) in the bundle, relative to it. */
export function countIosApp(app: string): BinaryCount[] {
  const counts: BinaryCount[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && statSync(file).size >= 4) {
        const bytes = readFileSync(file);
        const magic = bytes.readUInt32BE(0);
        // MH_MAGIC_64 / MH_CIGAM_64, FAT_MAGIC (and _64), either byte order.
        if (
          [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)
        ) {
          counts.push({ name: path.relative(app, file), goRuntimes: countGoRuntimes(bytes) });
        }
      }
    }
  };
  walk(app);
  return counts;
}

const USAGE = "Usage: bun scripts/check-go-runtimes.ts <app.apk | App.app>...";

export function main(argv: readonly string[]): number {
  if (argv.length === 0) {
    console.error(USAGE);
    return 2;
  }
  let failed = false;
  for (const target of argv) {
    let problems: string[];
    let counts: BinaryCount[];
    if (target.endsWith(".apk")) {
      counts = countApk(target);
      problems = assessApk(counts);
    } else if (target.endsWith(".app")) {
      const executable = path.basename(target, ".app");
      counts = countIosApp(target);
      problems = assessIosApp(executable, counts);
    } else {
      console.error(`${target}: not an .apk or .app\n${USAGE}`);
      return 2;
    }
    const carriers = counts.filter((count) => count.goRuntimes > 0).map((count) => count.name);
    if (problems.length === 0) {
      console.log(`PASS ${target}: one Go runtime per image (${carriers.join(", ")})`);
    } else {
      failed = true;
      console.error(`FAIL ${target}:\n  ${problems.join("\n  ")}`);
    }
  }
  return failed ? 1 : 0;
}
