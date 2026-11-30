import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { type Env, PROJECT_ROOT, runChecked } from "./process";

/**
 * libghostty-vt for the terminal module: upstream Ghostty's
 * terminal-state library, built with Zig from one pinned commit for the iOS
 * device and simulator slices and the app's two Android ABIs.
 *
 * The build output is vendored under modules/noli-terminal/vendor so app
 * builds need no Zig and download nothing. The lock pins everything that
 * decides those bytes: the Ghostty commit (checked after checkout), the Zig
 * release (each host tarball by SHA-256), the build flags, our patches (by
 * SHA-256) and the Android NDK, and it records the SHA-256 of every vendored
 * file. `verify` rebuilds from scratch and requires the same bytes; CI runs
 * it, so a vendored file nobody can reproduce fails the pipeline. Zig checks
 * Ghostty's own dependencies against the content hashes in build.zig.zon.
 */
export const MODULE_DIR = path.join(PROJECT_ROOT, "modules", "noli-terminal");
export const LOCK_FILE = path.join(MODULE_DIR, "libghostty-vt.lock.json");
export const VENDOR_DIR = path.join(MODULE_DIR, "vendor", "libghostty-vt");
export const PATCH_DIR = path.join(MODULE_DIR, "scripts", "patches");
export const PLATFORMS = ["apple", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The Apple slices the app links; the macOS one is built only for the core's host test. */
const IOS_SLICES = ["ios-arm64", "ios-arm64-simulator"] as const;
const XCFRAMEWORK = "apple/GhosttyVt.xcframework";

export interface Lock {
  readonly ghostty: { readonly repository: string; readonly commit: string };
  readonly zig: {
    readonly version: string;
    readonly tarballs: Readonly<Record<string, { readonly url: string; readonly sha256: string }>>;
  };
  readonly flags: readonly string[];
  /** Patch file name → SHA-256, applied in name order. */
  readonly patches: Readonly<Record<string, string>>;
  readonly android: {
    readonly ndk: string;
    /** ABI → Zig target. */
    readonly targets: Readonly<Record<string, string>>;
  };
  /** Vendored path (relative to vendor/libghostty-vt) → SHA-256, per platform. */
  readonly outputs: Readonly<Record<Platform, Readonly<Record<string, string>>>>;
}

const HEX64 = /^[0-9a-f]{64}$/;

function fail(what: string): never {
  throw new Error(`libghostty-vt.lock.json: ${what}`);
}

function hashes(value: unknown, what: string): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(`${what} is not an object`);
  for (const [key, hash] of Object.entries(value)) {
    if (typeof hash !== "string" || !HEX64.test(hash)) fail(`${what}.${key} is not a SHA-256`);
  }
  return value as Record<string, string>;
}

/** Parses and checks the lock; every pin must be exact. */
export function parseLock(text: string): Lock {
  const lock = JSON.parse(text) as Lock;
  if (!/^[0-9a-f]{40}$/.test(lock.ghostty?.commit ?? ""))
    fail("ghostty.commit is not a full commit hash");
  if (!lock.ghostty.repository?.startsWith("https://"))
    fail("ghostty.repository is not an https URL");
  if (!/^\d+\.\d+\.\d+$/.test(lock.zig?.version ?? "")) fail("zig.version is not an exact release");
  for (const [host, tarball] of Object.entries(lock.zig.tarballs ?? {})) {
    if (!tarball.url.startsWith("https://ziglang.org/download/"))
      fail(`zig.tarballs.${host}.url is not ziglang.org`);
    if (!HEX64.test(tarball.sha256)) fail(`zig.tarballs.${host}.sha256 is not a SHA-256`);
  }
  if (!Array.isArray(lock.flags) || lock.flags.some((flag) => !flag.startsWith("-D"))) {
    fail("flags must be -D build options");
  }
  hashes(lock.patches, "patches");
  if (!/^\d+\.\d+\.\d+$/.test(lock.android?.ndk ?? ""))
    fail("android.ndk is not an exact NDK version");
  for (const platform of PLATFORMS) hashes(lock.outputs?.[platform], `outputs.${platform}`);
  return lock;
}

export function readLock(file = LOCK_FILE): Lock {
  return parseLock(readFileSync(file, "utf8"));
}

/** The Zig tarball key for a Node `process.platform`/`process.arch` pair. */
export function hostKey(platform: string, arch: string): string {
  const os = platform === "darwin" ? "macos" : platform;
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : arch;
  return `${cpu}-${os}`;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** SHA-256 of every file under `root`, keyed by its `/`-separated relative path. */
export function hashTree(root: string, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(path.join(root, prefix))) return result;
  for (const name of readdirSync(path.join(root, prefix)).sort()) {
    const relative = prefix === "" ? name : `${prefix}/${name}`;
    if (statSync(path.join(root, relative)).isDirectory())
      Object.assign(result, hashTree(root, relative));
    else result[relative] = sha256(readFileSync(path.join(root, relative)));
  }
  return result;
}

/** Problems between what the lock expects and what is on disk; empty when they agree. */
export function compareOutputs(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
  label: string,
): string[] {
  const problems: string[] = [];
  if (Object.keys(expected).length === 0) problems.push(`${label}: the lock records no files`);
  for (const [file, hash] of Object.entries(expected)) {
    if (actual[file] === undefined) problems.push(`${label}: ${file} is missing`);
    else if (actual[file] !== hash)
      problems.push(`${label}: ${file} has SHA-256 ${actual[file]}, the lock ${hash}`);
  }
  for (const file of Object.keys(actual)) {
    if (expected[file] === undefined) problems.push(`${label}: ${file} is not in the lock`);
  }
  return problems;
}

/**
 * The xcframework's Info.plist for the iOS slices, written byte for byte the
 * same on every build (xcodebuild's own output orders keys by its version).
 */
export function xcframeworkPlist(): string {
  const library = (id: string, variant: string | null) =>
    [
      "\t\t<dict>",
      "\t\t\t<key>BinaryPath</key>",
      "\t\t\t<string>libghostty-vt-static.a</string>",
      "\t\t\t<key>HeadersPath</key>",
      "\t\t\t<string>Headers</string>",
      "\t\t\t<key>LibraryIdentifier</key>",
      `\t\t\t<string>${id}</string>`,
      "\t\t\t<key>LibraryPath</key>",
      "\t\t\t<string>libghostty-vt-static.a</string>",
      "\t\t\t<key>SupportedArchitectures</key>",
      "\t\t\t<array>",
      "\t\t\t\t<string>arm64</string>",
      "\t\t\t</array>",
      "\t\t\t<key>SupportedPlatform</key>",
      "\t\t\t<string>ios</string>",
      ...(variant
        ? ["\t\t\t<key>SupportedPlatformVariant</key>", `\t\t\t<string>${variant}</string>`]
        : []),
      "\t\t</dict>",
    ].join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>AvailableLibraries</key>",
    "\t<array>",
    library("ios-arm64", null),
    library("ios-arm64-simulator", "simulator"),
    "\t</array>",
    "\t<key>CFBundlePackageType</key>",
    "\t<string>XFWK</string>",
    "\t<key>XCFrameworkFormatVersion</key>",
    "\t<string>1.0</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/**
 * Sets every member of a BSD `ar` archive to mode 100644, uid 0 and gid 0.
 * Member modes are the object files' permissions when the archive was made,
 * which follow the umask and Zig's cache state, so two clean builds of the
 * same inputs otherwise differ in those header bytes. Sizes and offsets are
 * untouched, so the symbol table stays valid.
 */
export function normalizeArchiveHeaders(bytes: Uint8Array): Buffer {
  const out = Buffer.from(bytes);
  if (out.subarray(0, 8).toString("latin1") !== "!<arch>\n") {
    throw new Error("not an ar archive");
  }
  let offset = 8;
  while (offset < out.length) {
    if (out.subarray(offset + 58, offset + 60).toString("latin1") !== "`\n") {
      throw new Error(`ar member header at byte ${offset} is malformed`);
    }
    const size = Number(
      out
        .subarray(offset + 48, offset + 58)
        .toString("latin1")
        .trim(),
    );
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`ar member at byte ${offset} has an invalid size`);
    }
    out.write("0     ", offset + 28, "latin1");
    out.write("0     ", offset + 34, "latin1");
    out.write("100644  ", offset + 40, "latin1");
    offset += 60 + size + (size % 2);
  }
  if (offset !== out.length) throw new Error("ar archive ends inside a member");
  return out;
}

/**
 * Everything a build reads lives under this one fixed directory: Zig, the
 * Ghostty checkout, Zig's package cache and the install prefix. Zig embeds
 * absolute source and cache paths in the static archives' debug data and in
 * its cache hashes, so the same bytes come out only when every build uses
 * the same paths (measured: identical inputs under two cache roots gave two
 * different archives, even after `strip -S -x`).
 */
export const BUILD_ROOT = "/tmp/noli-libghostty-vt";

/** Downloads (once) and verifies the pinned Zig for this host; returns the zig binary. */
function ensureZig(lock: Lock, cache: string): string {
  const host = hostKey(process.platform, process.arch);
  const tarball = lock.zig.tarballs[host];
  if (!tarball) throw new Error(`No Zig ${lock.zig.version} tarball is pinned for ${host}.`);
  const dir = path.join(cache, `zig-${lock.zig.version}-${host}-${tarball.sha256.slice(0, 12)}`);
  const zig = path.join(dir, "zig");
  if (!existsSync(zig)) {
    const archive = path.join(cache, `zig-${lock.zig.version}-${host}.tar.xz`);
    mkdirSync(cache, { recursive: true });
    runChecked("curl", ["-fsSL", "--retry", "3", "-o", archive, tarball.url], { inherit: true });
    const actual = sha256(readFileSync(archive));
    if (actual !== tarball.sha256) {
      rmSync(archive, { force: true });
      throw new Error(`Zig tarball SHA-256 ${actual} does not match the lock (${tarball.sha256}).`);
    }
    const staging = mkdtempSync(path.join(cache, "zig-"));
    runChecked("tar", ["-xJf", archive, "--strip-components=1", "-C", staging]);
    rmSync(archive, { force: true });
    rmSync(dir, { recursive: true, force: true });
    cpSync(staging, dir, { recursive: true });
    rmSync(staging, { recursive: true, force: true });
  }
  const version = runChecked(zig, ["version"]).stdout.trim();
  if (version !== lock.zig.version)
    throw new Error(`${zig} is Zig ${version}, not ${lock.zig.version}.`);
  return zig;
}

/** A clean checkout of the pinned commit with our patches applied; returns its directory. */
function ensureSource(lock: Lock, cache: string): string {
  const dir = path.join(cache, `ghostty-${lock.ghostty.commit.slice(0, 12)}`);
  if (!existsSync(path.join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    runChecked("git", ["init", "-q", dir]);
    runChecked(
      "git",
      ["-C", dir, "fetch", "-q", "--depth", "1", lock.ghostty.repository, lock.ghostty.commit],
      {
        inherit: true,
      },
    );
  }
  runChecked("git", ["-C", dir, "checkout", "-q", "-f", "--detach", lock.ghostty.commit]);
  runChecked("git", ["-C", dir, "clean", "-q", "-fdx", "-e", ".zig-cache"]);
  const head = runChecked("git", ["-C", dir, "rev-parse", "HEAD"]).stdout.trim();
  if (head !== lock.ghostty.commit)
    throw new Error(`Ghostty checkout is ${head}, not ${lock.ghostty.commit}.`);
  const available = readdirSync(PATCH_DIR)
    .filter((name) => name.endsWith(".patch"))
    .sort();
  const pinned = Object.keys(lock.patches).sort();
  if (available.join("\n") !== pinned.join("\n")) {
    throw new Error(
      `Patches on disk (${available.join(", ")}) differ from the lock (${pinned.join(", ")}).`,
    );
  }
  for (const name of pinned) {
    const file = path.join(PATCH_DIR, name);
    const actual = sha256(readFileSync(file));
    if (actual !== lock.patches[name])
      throw new Error(`${name} has SHA-256 ${actual}, the lock ${lock.patches[name]}.`);
    runChecked("git", ["-C", dir, "apply", file]);
  }
  return dir;
}

function zigBuild(zig: string, source: string, cache: string, args: readonly string[], env: Env) {
  runChecked(zig, ["build", "-j4", ...args], {
    cwd: source,
    inherit: true,
    // Ghostty's dependencies are fetched once and checked against build.zig.zon.
    env: { ...env, ZIG_GLOBAL_CACHE_DIR: path.join(cache, "zig-global") },
  });
}

function copyHeaders(from: string, out: string) {
  rmSync(path.join(out, "include"), { recursive: true, force: true });
  cpSync(from, path.join(out, "include"), { recursive: true });
}

function freshPrefix(cache: string, name: string): string {
  const prefix = path.join(cache, `prefix-${name}`);
  rmSync(prefix, { recursive: true, force: true });
  return prefix;
}

function buildApple(
  lock: Lock,
  zig: string,
  source: string,
  cache: string,
  out: string,
  env: Env,
  macos: string | null,
) {
  if (process.platform !== "darwin")
    throw new Error("The Apple slices build only on macOS (xcodebuild, Apple SDKs).");
  const prefix = freshPrefix(cache, "apple");
  try {
    zigBuild(zig, source, cache, [...lock.flags, "-Demit-xcframework=true", "-p", prefix], env);
    const built = path.join(prefix, "lib", "ghostty-vt.xcframework");
    const target = path.join(out, XCFRAMEWORK);
    rmSync(target, { recursive: true, force: true });
    for (const slice of IOS_SLICES) {
      mkdirSync(path.join(target, slice), { recursive: true });
      const archive = path.join(target, slice, "libghostty-vt-static.a");
      cpSync(path.join(built, slice, "libghostty-vt-static.a"), archive);
      // Debug info and local symbols: build paths the app has no use for (T3 strips them too).
      // ZERO_AR_DATE zeroes member dates; normalizeArchiveHeaders fixes modes and owners.
      runChecked("xcrun", ["strip", "-S", "-x", archive], { env: { ...env, ZERO_AR_DATE: "1" } });
      writeFileSync(archive, normalizeArchiveHeaders(readFileSync(archive)));
      cpSync(path.join(built, slice, "Headers"), path.join(target, slice, "Headers"), {
        recursive: true,
      });
    }
    writeFileSync(path.join(target, "Info.plist"), xcframeworkPlist());
    copyHeaders(path.join(prefix, "include"), out);
    if (macos !== null) {
      mkdirSync(macos, { recursive: true });
      cpSync(path.join(prefix, "lib", "libghostty-vt.a"), path.join(macos, "libghostty-vt.a"));
      copyHeaders(path.join(prefix, "include"), macos);
    }
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
}

function buildAndroid(
  lock: Lock,
  zig: string,
  source: string,
  cache: string,
  out: string,
  env: Env,
) {
  const ndk = env.ANDROID_NDK_HOME;
  if (!ndk || path.basename(ndk) !== lock.android.ndk) {
    throw new Error(`Set ANDROID_NDK_HOME to NDK ${lock.android.ndk} (found ${ndk ?? "nothing"}).`);
  }
  const hostTag = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  const strip = path.join(ndk, "toolchains", "llvm", "prebuilt", hostTag, "bin", "llvm-strip");
  for (const [abi, target] of Object.entries(lock.android.targets)) {
    const prefix = freshPrefix(cache, abi);
    try {
      zigBuild(zig, source, cache, [...lock.flags, `-Dtarget=${target}`, "-p", prefix], {
        ...env,
        ANDROID_NDK_HOME: ndk,
      });
      const library = path.join(out, "android", "jniLibs", abi, "libghostty-vt.so");
      mkdirSync(path.dirname(library), { recursive: true });
      cpSync(path.join(prefix, "lib", "libghostty-vt.so.0.1.0"), library);
      runChecked(strip, ["--strip-unneeded", library]);
      copyHeaders(path.join(prefix, "include"), out);
    } finally {
      rmSync(prefix, { recursive: true, force: true });
    }
  }
}

/** Builds one platform's libraries into `out` (the vendor directory by default). */
export function build(
  platform: Platform,
  options: { out?: string; macos?: string | null; env?: Env } = {},
) {
  const env = options.env ?? process.env;
  const lock = readLock();
  const cache = BUILD_ROOT;
  const out = options.out ?? VENDOR_DIR;
  const zig = ensureZig(lock, cache);
  const source = ensureSource(lock, cache);
  if (platform === "apple") buildApple(lock, zig, source, cache, out, env, options.macos ?? null);
  else buildAndroid(lock, zig, source, cache, out, env);
  cpSync(path.join(source, "LICENSE"), path.join(out, "LICENSE"));
}

/** The files the lock records for `platform`: its libraries, plus the shared headers and licence. */
export function lockedFiles(tree: Readonly<Record<string, string>>, platform: Platform) {
  return Object.fromEntries(
    Object.entries(tree).filter(
      ([file]) =>
        file.startsWith(platform === "apple" ? "apple/" : "android/") ||
        file.startsWith("include/") ||
        file === "LICENSE",
    ),
  );
}

const USAGE = `Usage:
  bun scripts/libghostty-vt.ts build <apple|android> [--out DIR] [--macos DIR]
  bun scripts/libghostty-vt.ts verify <apple|android> [--macos DIR] [--out DIR]
  bun scripts/libghostty-vt.ts check
  bun scripts/libghostty-vt.ts lock <apple|android>

build   rebuilds from the pinned Ghostty commit and Zig into vendor/libghostty-vt (or --out).
verify  rebuilds into a scratch directory (or --out, kept) and fails unless every file matches the lock.
check   fails unless the vendored files match the lock (no build).
lock    records the vendored files' SHA-256 in the lock (after a deliberate rebuild).
--macos also writes the macOS static library and headers there (for the core's host test).
Android needs ANDROID_NDK_HOME set to the pinned NDK.`;

export function main(argv: readonly string[], env: Env = process.env): number {
  const [command, platformArg, ...rest] = argv;
  let out: string | undefined;
  let macos: string | null = null;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    const value = rest[index + 1];
    if (arg === "--out" && value) out = path.resolve(value);
    else if (arg === "--macos" && value) macos = path.resolve(value);
    else {
      console.error(USAGE);
      return 2;
    }
    index++;
  }
  if (command === "check") {
    const lock = readLock();
    const tree = hashTree(VENDOR_DIR);
    const problems = PLATFORMS.flatMap((platform) =>
      compareOutputs(lock.outputs[platform], lockedFiles(tree, platform), `vendored ${platform}`),
    );
    for (const problem of problems) console.error(problem);
    if (problems.length === 0) console.log("Vendored libghostty-vt matches the lock.");
    return problems.length === 0 ? 0 : 1;
  }
  const platform = PLATFORMS.find((candidate) => candidate === platformArg);
  if (!platform) {
    console.error(USAGE);
    return 2;
  }
  if (command === "build") {
    build(platform, { out, macos, env });
    return 0;
  }
  if (command === "lock") {
    const lock = readLock();
    const patches = Object.fromEntries(
      readdirSync(PATCH_DIR)
        .filter((name) => name.endsWith(".patch"))
        .sort()
        .map((name) => [name, sha256(readFileSync(path.join(PATCH_DIR, name)))]),
    );
    const outputs = { ...lock.outputs, [platform]: lockedFiles(hashTree(VENDOR_DIR), platform) };
    writeFileSync(LOCK_FILE, `${JSON.stringify({ ...lock, patches, outputs }, null, 2)}\n`);
    return 0;
  }
  if (command === "verify") {
    const lock = readLock();
    // --out keeps the rebuilt files (CI uploads them when they differ).
    const scratch = out ?? mkdtempSync(path.join(tmpdir(), "libghostty-vt-verify-"));
    try {
      build(platform, { out: scratch, macos, env });
      const problems = compareOutputs(
        lock.outputs[platform],
        lockedFiles(hashTree(scratch), platform),
        `rebuilt ${platform}`,
      );
      for (const problem of problems) console.error(problem);
      if (problems.length > 0) return 1;
      console.log(
        `Rebuilt ${platform} libghostty-vt matches the lock (${Object.keys(lock.outputs[platform]).length} files).`,
      );
      return 0;
    } finally {
      if (out === undefined) rmSync(scratch, { recursive: true, force: true });
    }
  }
  console.error(USAGE);
  return 2;
}
