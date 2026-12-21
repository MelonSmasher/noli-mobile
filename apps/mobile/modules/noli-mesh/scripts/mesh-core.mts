// oxlint-disable effecttsgo/node-builtin-import -- A build-time script that node runs before the native builds.
/**
 * Fetches Mesh Core's mobile packages for the noli-mesh module, verified against the lock
 * (`mesh-core.lock.json`, the trust root) by Mesh Core's own consumer (`vendor/noli-mesh-core/`):
 *   node apps/mobile/modules/noli-mesh/scripts/mesh-core.mts fetch <ios|android>... [--from DIR] [--offline] [--cache DIR]
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const MODULE_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);
export const LOCK_FILE = NodePath.join(MODULE_DIR, "mesh-core.lock.json");
export const CONSUMER = NodePath.join(
  MODULE_DIR,
  "scripts",
  "vendor",
  "noli-mesh-core",
  "mobile_consumer.py",
);
export const PLATFORMS = ["ios", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * The app's floor on each platform (`.noli-port/PORT-PLAN.md` decision 8):
 * the consumer refuses a package built for a higher one.
 */
export const APP_MINIMUM: Readonly<Record<Platform, string>> = { ios: "18.0", android: "26" };

/** Where the build reads each platform's package. */
export function vendorPath(platform: Platform, moduleDir = MODULE_DIR): string {
  return NodePath.join(moduleDir, "vendor", "mesh-core", platform);
}

interface FileRecord {
  readonly filename: string;
  readonly sha256: string;
  readonly size: number;
}

export interface MeshCoreLock {
  readonly registry: string;
  readonly version: string;
  readonly source_commit: string;
  readonly mobile_c_abi: number;
  readonly platforms: Readonly<
    Record<Platform, { readonly manifest: FileRecord; readonly archive: FileRecord }>
  >;
}

/**
 * The mobile C ABI the module is built for, exactly: it calls the forwarded dial ABI 2 added.
 * The podspec and the JNI shim refuse any other header too.
 */
export const MOBILE_C_ABI = 2;

/**
 * Reads the fields the download needs, and refuses a lock for another mobile C ABI. Everything
 * else in the lock is checked by the reference consumer, which rejects any deviation.
 */
export function readLock(file = LOCK_FILE): MeshCoreLock {
  const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as MeshCoreLock;
  if (typeof parsed.registry !== "string" || typeof parsed.version !== "string") {
    throw new Error(`${file} is not a Mesh Core mobile lock.`);
  }
  if (parsed.mobile_c_abi !== MOBILE_C_ABI) {
    throw new Error(
      `${file} pins mobile_c_abi ${String(parsed.mobile_c_abi)}; this module needs ${MOBILE_C_ABI}.`,
    );
  }
  return parsed;
}

/**
 * Where the package bytes come from: the public GitHub release (anonymous),
 * files already on disk (`--from`), or only verified cache entries (`--offline`).
 */
export type Source =
  | { readonly kind: "registry" }
  | { readonly kind: "mirror"; readonly dir: string }
  | { readonly kind: "cache" };

export function resolveSource(from: string | undefined, offline: boolean): Source {
  if (from !== undefined) return { kind: "mirror", dir: NodePath.resolve(from) };
  if (offline) return { kind: "cache" };
  return { kind: "registry" };
}

export function defaultCache(env: NodeJS.ProcessEnv): string {
  const base = env.XDG_CACHE_HOME || NodePath.join(NodeOS.homedir(), ".cache");
  return NodePath.join(base, "noli-mobile", "mesh-core");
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
    APP_MINIMUM[options.platform],
    ...(options.mirror === undefined ? [] : ["--from", options.mirror]),
    ...(options.offline ? ["--offline"] : []),
  ];
}

export interface FetchOptions {
  readonly platform: Platform;
  readonly source: Source;
  readonly cache: string;
  readonly lockFile?: string;
  readonly dest?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly python?: string;
}

/** Fetches, verifies and atomically installs one platform's package. Returns the consumer's report. */
export function fetchPackage(options: FetchOptions): string {
  const lockFile = options.lockFile ?? LOCK_FILE;
  readLock(lockFile);
  const dest = options.dest ?? vendorPath(options.platform);
  NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
  const result = NodeChildProcess.spawnSync(
    options.python ?? "python3",
    consumerArgs({
      lockFile,
      platform: options.platform,
      dest,
      cache: options.cache,
      mirror: options.source.kind === "mirror" ? options.source.dir : undefined,
      offline: options.source.kind === "cache",
    }),
    { encoding: "utf8", env: options.env ?? process.env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || `mobile_consumer.py exited ${result.status}`,
    );
  }
  return result.stdout.trim();
}

const USAGE = `Usage:
  node apps/mobile/modules/noli-mesh/scripts/mesh-core.mts fetch <ios|android>... [--from DIR] [--offline] [--cache DIR]

Verifies Mesh Core's mobile packages against apps/mobile/modules/noli-mesh/mesh-core.lock.json
with the reference consumer and installs them under apps/mobile/modules/noli-mesh/vendor/mesh-core/.`;

export function main(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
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
    if (arg === "--from" || arg === "--cache") {
      const value = rest[++index];
      if (value === undefined || value === "" || value.startsWith("--")) {
        console.error(`${arg} needs a directory.\n${USAGE}`);
        return 2;
      }
      if (arg === "--from") from = value;
      else cache = value;
    } else if (arg === "--offline") offline = true;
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

// Run as a script (paths compared through symlinks, such as macOS's /tmp).
if (
  process.argv[1] !== undefined &&
  NodeFS.realpathSync(process.argv[1]) ===
    NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
) {
  process.exitCode = main(process.argv.slice(2));
}
