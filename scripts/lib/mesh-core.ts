import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { ANDROID_MIN_SDK, IOS_DEPLOYMENT_TARGET } from "../../app.config";
import { type Env, PROJECT_ROOT, run } from "./process";

/**
 * Mesh Core's mobile packages (the GitHub releases of
 * MelonSmasher/noli-mesh-core) for the noli-runtime module.
 *
 * The lock is the trust root: it pins the release, its source commit, the
 * `mobile_c_abi`, the target slices and the SHA-256 and size of each
 * platform's manifest and archive. Verification and extraction are Mesh
 * Core's reference consumer (`scripts/vendor/noli-mesh-core/`, copied from
 * the tag the lock pins), so this app applies exactly the published consumer
 * contract: nothing is staged unless every byte matches the lock, and nothing
 * falls back to another version, a source build or `latest`.
 */
export const MODULE_DIR = path.join(PROJECT_ROOT, "modules", "noli-runtime");
export const LOCK_FILE = path.join(MODULE_DIR, "mesh-core.lock.json");
export const CONSUMER = path.join(
  PROJECT_ROOT,
  "scripts",
  "vendor",
  "noli-mesh-core",
  "mobile_consumer.py",
);
export const PLATFORMS = ["ios", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Where the build reads each platform's package (a symlink the consumer switches atomically). */
export function vendorPath(platform: Platform, moduleDir = MODULE_DIR): string {
  return path.join(moduleDir, "vendor", "mesh-core", platform);
}

/** The app's floor for each platform; the consumer refuses a package built for a higher one. */
export function appMinimum(platform: Platform): string {
  return platform === "ios" ? IOS_DEPLOYMENT_TARGET : String(ANDROID_MIN_SDK);
}

interface FileRecord {
  readonly filename: string;
  readonly sha256: string;
  readonly size: number;
}

export interface MeshCoreLock {
  readonly registry: string;
  readonly version: string;
  readonly mobile_c_abi: number;
  readonly platforms: Readonly<
    Record<Platform, { readonly manifest: FileRecord; readonly archive: FileRecord }>
  >;
}

/**
 * Reads the two fields the download needs. Everything else in the lock is
 * checked by the reference consumer, which rejects any deviation.
 */
export function readLock(file = LOCK_FILE): MeshCoreLock {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as MeshCoreLock;
  if (typeof parsed.registry !== "string" || typeof parsed.version !== "string") {
    throw new Error(`${file} is not a Mesh Core mobile lock.`);
  }
  return parsed;
}

/**
 * Where the package bytes come from. `registry` lets the reference consumer
 * download the public GitHub release anonymously; `mirror` reads files
 * already on disk (`--from`); `cache` (`--offline`) uses only verified cache
 * entries.
 */
export type Source =
  | { readonly kind: "registry" }
  | { readonly kind: "mirror"; readonly dir: string }
  | { readonly kind: "cache" };

export function resolveSource(from: string | undefined, offline: boolean): Source {
  if (from !== undefined) return { kind: "mirror", dir: path.resolve(from) };
  if (offline) return { kind: "cache" };
  return { kind: "registry" };
}

export function defaultCache(env: Env): string {
  const base = env.XDG_CACHE_HOME || path.join(homedir(), ".cache");
  return path.join(base, "noli-mobile", "mesh-core");
}

export interface FetchOptions {
  readonly platform: Platform;
  readonly source: Source;
  readonly cache: string;
  readonly lockFile?: string;
  readonly dest?: string;
  readonly env?: Env;
  readonly python?: string;
}

/** The reference consumer's command line for one fetch. */
export function consumerArgs(options: {
  readonly lockFile: string;
  readonly platform: Platform;
  readonly dest: string;
  readonly cache: string;
  readonly mirror?: string;
  readonly offline: boolean;
}): string[] {
  return [
    CONSUMER,
    "fetch",
    options.lockFile,
    options.platform,
    options.dest,
    "--cache",
    options.cache,
    "--app-minimum",
    appMinimum(options.platform),
    ...(options.mirror === undefined ? [] : ["--from", options.mirror]),
    ...(options.offline ? ["--offline"] : []),
  ];
}

/** Fetches, verifies and atomically installs one platform's package. Returns the consumer's report. */
export function fetchPackage(options: FetchOptions): string {
  const lockFile = options.lockFile ?? LOCK_FILE;
  const dest = options.dest ?? vendorPath(options.platform);
  const source = options.source;
  mkdirSync(path.dirname(dest), { recursive: true });
  const result = run(
    options.python ?? "python3",
    consumerArgs({
      lockFile,
      platform: options.platform,
      dest,
      cache: options.cache,
      mirror: source.kind === "mirror" ? source.dir : undefined,
      offline: source.kind === "cache",
    }),
    { env: options.env },
  );
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || `mobile_consumer.py exited ${result.status}`,
    );
  }
  return result.stdout.trim();
}

const USAGE = `Usage:
  bun scripts/mesh-core.ts fetch <ios|android>... [--from DIR] [--offline] [--cache DIR]

Verifies Mesh Core's mobile packages against modules/noli-runtime/mesh-core.lock.json
with the reference consumer and installs them under modules/noli-runtime/vendor/mesh-core/.`;

export function main(argv: readonly string[], env: Env = process.env): number {
  const [command, ...rest] = argv;
  if (command !== "fetch") {
    console.error(USAGE);
    return 2;
  }
  const platforms: Platform[] = [];
  let from: string | undefined;
  let cache: string | undefined;
  let offline = false;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (arg === "--from") from = rest[++index];
    else if (arg === "--cache") cache = rest[++index];
    else if (arg === "--offline") offline = true;
    else if (arg === "ios" || arg === "android") platforms.push(arg);
    else {
      console.error(`Unknown argument ${JSON.stringify(arg)}.\n${USAGE}`);
      return 2;
    }
  }
  if (platforms.length === 0) {
    console.error(USAGE);
    return 2;
  }
  try {
    const source = resolveSource(from, offline);
    for (const platform of platforms) {
      console.log(fetchPackage({ platform, source, cache: cache ?? defaultCache(env), env }));
    }
    return 0;
  } catch (error) {
    console.error(`mesh-core: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
