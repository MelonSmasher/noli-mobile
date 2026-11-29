import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { ZipFile } from "./check-16k";
import type { Fetch } from "./contracts-provenance";
import { MODULE_DIR, readLock as readMeshCoreLock } from "./mesh-core";
import type { Env } from "./process";

/**
 * Noli's Rust client facade (`noli-client-mobile`) as published by a
 * `client-mobile-v*` GitHub release of MelonSmasher/noli, for the
 * noli-runtime module.
 *
 * `modules/noli-runtime/client-mobile.lock.json` is the trust root: it pins
 * the release, its source commit, `mobile_c_abi`, UniFFI, the SHA-256 and
 * size of the release's `provenance.json`, and of every file this app uses.
 * The provenance pins every entry of every archive. `fetch` accepts nothing
 * else: a different byte, file, entry, version, ABI or source fails, and
 * nothing falls back to another version or a source build. Verified files are
 * extracted once to `vendor/.client-mobile.versions/<provenance SHA-256>/`
 * and `vendor/client-mobile` is switched to them by renaming a new symlink
 * over it, so a build sees the old or the new complete copy.
 */
export const LOCK_FILE = path.join(MODULE_DIR, "client-mobile.lock.json");
export const REGISTRY = "https://github.com/MelonSmasher/noli/releases/download/client-mobile-v";
/**
 * Hosts a download may reach: the release page and the object stores GitHub
 * redirects asset downloads to. Anything else, or plain HTTP, is refused.
 */
export const DOWNLOAD_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);
const MAX_REDIRECTS = 5;
/** provenance.json is fetched before anything pins its size. */
const PROVENANCE_LIMIT = 16 * 1024 * 1024;
export const VENDOR_LINK = path.join(MODULE_DIR, "vendor", "client-mobile");

/** The release files the app links, and what is taken from each. */
export const USED_FILES = [
  "NoliClientMobile.xcframework.zip",
  "noli-client-mobile-android.zip",
  "noli-client-mobile-bindings.zip",
  "noli-client-mobile-notices.zip",
  "licenses.json",
] as const;
export type UsedFile = (typeof USED_FILES)[number];

interface FileRecord {
  readonly sha256: string;
  readonly size: number;
}

export interface ClientMobileLock {
  readonly schema_version: 1;
  readonly registry: string;
  readonly package: "noli-client-mobile";
  readonly version: string;
  readonly tag: string;
  readonly source_commit: string;
  readonly mobile_c_abi: number;
  readonly uniffi: string;
  readonly provenance: FileRecord;
  readonly files: Readonly<Record<UsedFile, FileRecord>>;
}

/** The parts of the release's provenance.json this consumer relies on. */
interface Provenance {
  readonly package: string;
  readonly version: string;
  readonly tag: string | null;
  readonly source: { readonly commit: string };
  readonly mobile_c_abi: number;
  readonly uniffi: string;
  readonly files: readonly { name: string; size: number; sha256: string }[];
  readonly contents: Readonly<Record<string, readonly { path: string; sha256: string }[]>>;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const HEX64 = /^[0-9a-f]{64}$/;

function fail(message: string): never {
  throw new Error(`client-mobile: ${message}`);
}

function checkRecord(name: string, bytes: Uint8Array, record: FileRecord): void {
  if (bytes.length !== record.size)
    fail(`${name} is ${bytes.length} bytes, the lock pins ${record.size}`);
  const digest = sha256(bytes);
  if (digest !== record.sha256)
    fail(`${name} has SHA-256 ${digest}, the lock pins ${record.sha256}`);
}

/** Validates the lock's shape and that it speaks the linked Mesh Core's ABI. */
export function checkLock(lock: ClientMobileLock, meshCoreAbi: number): void {
  if (lock.schema_version !== 1 || lock.package !== "noli-client-mobile")
    fail("not a client-mobile lock");
  if (lock.registry !== REGISTRY + lock.version)
    fail(`registry must be ${REGISTRY}${lock.version}`);
  if (lock.tag !== `client-mobile-v${lock.version}`)
    fail(`tag must be client-mobile-v${lock.version}`);
  if (!/^[0-9a-f]{40}$/.test(lock.source_commit)) fail("source_commit must be a 40-hex commit");
  if (lock.mobile_c_abi !== meshCoreAbi) {
    fail(
      `the facade needs mobile_c_abi ${lock.mobile_c_abi}; the pinned Mesh Core is ${meshCoreAbi}`,
    );
  }
  for (const record of [lock.provenance, ...USED_FILES.map((name) => lock.files[name])]) {
    if (
      !record ||
      !HEX64.test(record.sha256) ||
      !Number.isSafeInteger(record.size) ||
      record.size <= 0
    ) {
      fail("every pinned file needs a SHA-256 and a size");
    }
  }
}

/** Checks the provenance against the lock: the same release, source, ABI, UniFFI and files. */
export function checkProvenance(lock: ClientMobileLock, provenance: Provenance): void {
  const expect = (what: string, actual: unknown, wanted: unknown) => {
    if (actual !== wanted)
      fail(
        `provenance ${what} is ${JSON.stringify(actual)}, the lock pins ${JSON.stringify(wanted)}`,
      );
  };
  expect("package", provenance.package, lock.package);
  expect("version", provenance.version, lock.version);
  expect("tag", provenance.tag, lock.tag);
  expect("source commit", provenance.source?.commit, lock.source_commit);
  expect("mobile_c_abi", provenance.mobile_c_abi, lock.mobile_c_abi);
  expect("uniffi", provenance.uniffi, lock.uniffi);
  for (const name of USED_FILES) {
    const published = provenance.files.find((file) => file.name === name);
    if (!published) fail(`provenance does not list ${name}`);
    expect(`${name} SHA-256`, published.sha256, lock.files[name].sha256);
    expect(`${name} size`, published.size, lock.files[name].size);
  }
}

/** Safe relative archive paths only: no absolute paths, `..`, or empty segments. */
export function safeEntryPath(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith("/") &&
    name.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * Reads every regular entry of a verified zip and requires exactly the
 * provenance's inventory with matching SHA-256s.
 */
export function readArchive(
  file: string,
  archive: string,
  provenance: Provenance,
): Map<string, Buffer> {
  const expected = provenance.contents[archive];
  if (!expected) fail(`provenance has no contents for ${archive}`);
  const zip = new ZipFile(file);
  const entries = new Map<string, Buffer>();
  try {
    for (const entry of zip.entries) {
      if (entry.name.endsWith("/")) continue;
      if (!safeEntryPath(entry.name))
        fail(`${archive} has an unsafe entry ${JSON.stringify(entry.name)}`);
      if (entries.has(entry.name)) fail(`${archive} has a duplicate entry ${entry.name}`);
      entries.set(entry.name, zip.read(entry));
    }
  } finally {
    zip.close();
  }
  const wanted = new Map(expected.map((item) => [item.path, item.sha256]));
  for (const [name, bytes] of entries) {
    const digest = wanted.get(name);
    if (digest === undefined) fail(`${archive} has ${name}, which the provenance does not list`);
    if (sha256(bytes) !== digest) fail(`${archive}:${name} does not match the provenance`);
  }
  for (const name of wanted.keys()) if (!entries.has(name)) fail(`${archive} lacks ${name}`);
  return entries;
}

/** Where each verified file goes inside the extracted copy. */
function layout(files: Map<UsedFile, string>, provenance: Provenance): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const put = (name: string, bytes: Buffer) => {
    if (out.has(name)) fail(`two files would extract to ${name}`);
    out.set(name, bytes);
  };
  for (const [name, bytes] of readArchive(
    files.get("NoliClientMobile.xcframework.zip")!,
    "NoliClientMobile.xcframework.zip",
    provenance,
  ))
    put(name, bytes);
  for (const [name, bytes] of readArchive(
    files.get("noli-client-mobile-android.zip")!,
    "noli-client-mobile-android.zip",
    provenance,
  ))
    put(name, bytes);
  for (const [name, bytes] of readArchive(
    files.get("noli-client-mobile-bindings.zip")!,
    "noli-client-mobile-bindings.zip",
    provenance,
  ))
    put(`bindings/${name}`, bytes);
  for (const [name, bytes] of readArchive(
    files.get("noli-client-mobile-notices.zip")!,
    "noli-client-mobile-notices.zip",
    provenance,
  ))
    put(`notices/${name}`, bytes);
  put("licenses.json", readFileSync(files.get("licenses.json")!));
  return out;
}

/**
 * Where release bytes come from: the public GitHub release (anonymous),
 * files already on disk (`--from`), or only verified cache entries
 * (`--offline`).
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

/** Downloads (or reads) one file and verifies it before anything uses it; verified bytes are cached by SHA-256. */
async function obtain(
  name: string,
  record: FileRecord,
  registry: string,
  source: Source,
  cache: string,
  fetcher: Fetch,
): Promise<string> {
  const cached = path.join(cache, record.sha256);
  if (existsSync(cached)) {
    // A corrupt cache entry is an error, never a cue to use something else.
    checkRecord(`cached ${name}`, readFileSync(cached), record);
    return cached;
  }
  let bytes: Buffer;
  if (source.kind === "cache") fail(`${name} is not in the verified cache (offline)`);
  if (source.kind === "mirror") bytes = readFileSync(path.join(source.dir, name));
  else bytes = await download(fetcher, `${registry}/${name}`, record.size);
  checkRecord(name, bytes, record);
  mkdirSync(cache, { recursive: true });
  const staging = `${cached}.${process.pid}.tmp`;
  writeFileSync(staging, bytes);
  renameSync(staging, cached);
  return cached;
}

/** Object-store redirects carry signatures in the query; never print them. */
function shown(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/**
 * An anonymous GET that follows redirects itself, so every hop must be HTTPS
 * to a host in DOWNLOAD_HOSTS, and that refuses a body over `limit` bytes.
 */
export async function download(fetcher: Fetch, url: string, limit: number): Promise<Buffer> {
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:" || !DOWNLOAD_HOSTS.has(current.hostname))
      fail(`refusing to download from ${shown(current)}`);
    const response = await fetcher(current.toString(), { redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) fail(`GET ${shown(current)} redirected without a Location header`);
      current = new URL(location, current);
      continue;
    }
    if (!response.ok) fail(`GET ${shown(current)} returned ${response.status}`);
    return await readLimited(response, limit, shown(current));
  }
  fail(`GET ${shown(new URL(url))} redirected more than ${MAX_REDIRECTS} times`);
}

/**
 * Reads a body chunk by chunk and cancels it as soon as it passes `limit`, so
 * an oversized response is never buffered past the chunk that crossed it.
 */
async function readLimited(response: Response, limit: number, shownUrl: string): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, total);
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      fail(`GET ${shownUrl} returned more than the pinned ${limit} bytes`);
    }
    chunks.push(value);
  }
}

/** Writes the verified copy once, then points VENDOR_LINK at it. Returns the copy's directory. */
export function install(files: Map<string, Buffer>, digest: string, link = VENDOR_LINK): string {
  if (!HEX64.test(digest)) fail("invalid version digest");
  const versions = path.join(path.dirname(link), `.${path.basename(link)}.versions`);
  const version = path.join(versions, digest);
  mkdirSync(versions, { recursive: true });
  if (!existsSync(version)) {
    const staging = mkdtempSync(path.join(versions, ".staging-"));
    try {
      for (const [name, bytes] of files) {
        const target = path.join(staging, name);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      renameSync(staging, version);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  // A version directory is written once; never use one that has changed since.
  const present = listFiles(version);
  if (
    present.length !== files.size ||
    present.some((name) => {
      const expected = files.get(name);
      return (
        expected === undefined ||
        sha256(readFileSync(path.join(version, name))) !== sha256(expected)
      );
    })
  ) {
    fail(`${version} differs from the verified release; delete it and fetch again`);
  }
  if (existsSync(link) && !lstatSync(link).isSymbolicLink())
    fail(`${link} exists and is not a managed symlink`);
  const next = `${link}.${process.pid}.link`;
  symlinkSync(path.relative(path.dirname(link), version), next);
  try {
    renameSync(next, link);
  } catch (error) {
    unlinkSync(next);
    throw error;
  }
  return version;
}

function listFiles(root: string, prefix = ""): string[] {
  return readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, name) : [name];
  });
}

export function defaultCache(env: Env): string {
  return path.join(
    env.XDG_CACHE_HOME || path.join(homedir(), ".cache"),
    "noli-mobile",
    "client-mobile",
  );
}

export interface FetchOptions {
  readonly source: Source;
  readonly cache: string;
  readonly lockFile?: string;
  readonly link?: string;
  readonly meshCoreAbi?: number;
  readonly fetch?: Fetch;
}

/** Verifies the pinned release end to end and installs it. Returns a one-line report. */
export async function fetchRelease(options: FetchOptions): Promise<string> {
  const lock = JSON.parse(readFileSync(options.lockFile ?? LOCK_FILE, "utf8")) as ClientMobileLock;
  checkLock(lock, options.meshCoreAbi ?? readMeshCoreLock().mobile_c_abi);
  const fetcher = options.fetch ?? fetch;
  const provenanceFile = await obtain(
    "provenance.json",
    lock.provenance,
    lock.registry,
    options.source,
    options.cache,
    fetcher,
  );
  const provenance = JSON.parse(readFileSync(provenanceFile, "utf8")) as Provenance;
  checkProvenance(lock, provenance);
  const files = new Map<UsedFile, string>();
  for (const name of USED_FILES) {
    files.set(
      name,
      await obtain(name, lock.files[name], lock.registry, options.source, options.cache, fetcher),
    );
  }
  const version = install(
    layout(files, provenance),
    lock.provenance.sha256,
    options.link ?? VENDOR_LINK,
  );
  return `Verified and extracted noli-client-mobile ${lock.version} (${lock.source_commit.slice(0, 8)}, mobile_c_abi ${lock.mobile_c_abi}, UniFFI ${lock.uniffi}) to ${version}`;
}

/**
 * Writes a lock for `version` after verifying the release against the
 * provenance SHA-256 the caller obtained out of band (the release page or
 * the tag's CI run), so the download alone is never the trust root.
 */
export async function pin(
  version: string,
  provenanceSha256: string,
  source: Source,
  cache: string,
  fetcher: Fetch = fetch,
): Promise<ClientMobileLock> {
  if (!HEX64.test(provenanceSha256)) fail("pass the release's provenance.json SHA-256");
  const registry = REGISTRY + version;
  let bytes: Buffer;
  if (source.kind === "mirror") bytes = readFileSync(path.join(source.dir, "provenance.json"));
  else if (source.kind === "registry")
    bytes = await download(fetcher, `${registry}/provenance.json`, PROVENANCE_LIMIT);
  else fail("pin needs the registry or --from");
  if (sha256(bytes) !== provenanceSha256)
    fail(`provenance.json has SHA-256 ${sha256(bytes)}, expected ${provenanceSha256}`);
  const provenance = JSON.parse(bytes.toString("utf8")) as Provenance;
  const record = (name: UsedFile): FileRecord => {
    const file = provenance.files.find((item) => item.name === name);
    if (!file) fail(`provenance does not list ${name}`);
    return { sha256: file.sha256, size: file.size };
  };
  const lock: ClientMobileLock = {
    schema_version: 1,
    registry,
    package: "noli-client-mobile",
    version,
    tag: `client-mobile-v${version}`,
    source_commit: provenance.source.commit,
    mobile_c_abi: provenance.mobile_c_abi,
    uniffi: provenance.uniffi,
    provenance: { sha256: provenanceSha256, size: bytes.length },
    files: Object.fromEntries(USED_FILES.map((name) => [name, record(name)])) as Record<
      UsedFile,
      FileRecord
    >,
  };
  checkProvenance(lock, provenance);
  // Pin only what fully verifies: download, check and extract everything into scratch.
  const scratch = mkdtempSync(path.join(tmpdir(), "client-mobile-pin-"));
  try {
    const lockFile = path.join(scratch, "lock.json");
    writeFileSync(lockFile, JSON.stringify(lock));
    await fetchRelease({
      source,
      cache,
      lockFile,
      link: path.join(scratch, "vendor", "client-mobile"),
      meshCoreAbi: lock.mobile_c_abi,
      fetch: fetcher,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return lock;
}

const USAGE = `Usage:
  bun scripts/client-mobile.ts fetch [--from DIR] [--offline] [--cache DIR]
  bun scripts/client-mobile.ts pin <version> <provenance.json SHA-256> [--from DIR]

fetch verifies the release modules/noli-runtime/client-mobile.lock.json pins and
installs it under modules/noli-runtime/vendor/client-mobile. pin prints a new lock.`;

export async function main(argv: readonly string[], env: Env = process.env): Promise<number> {
  const [command, ...rest] = argv;
  const positional: string[] = [];
  let from: string | undefined;
  let cache: string | undefined;
  let offline = false;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;
    if (arg === "--from") from = rest[++index];
    else if (arg === "--cache") cache = rest[++index];
    else if (arg === "--offline") offline = true;
    else positional.push(arg);
  }
  try {
    const source = resolveSource(from, offline);
    const cacheDir = cache ?? defaultCache(env);
    if (command === "fetch" && positional.length === 0) {
      console.log(await fetchRelease({ source, cache: cacheDir }));
      return 0;
    }
    if (command === "pin" && positional.length === 2) {
      console.log(
        JSON.stringify(await pin(positional[0]!, positional[1]!, source, cacheDir), null, 2),
      );
      return 0;
    }
    console.error(USAGE);
    return 2;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
