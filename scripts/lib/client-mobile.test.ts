/** @jest-environment node */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";

import {
  type ClientMobileLock,
  LOCK_FILE,
  REGISTRY,
  USED_FILES,
  checkLock,
  download,
  fetchRelease,
  pin,
  resolveSource,
  safeEntryPath,
} from "./client-mobile";
import type { Fetch } from "./contracts-provenance";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A stored (uncompressed) zip of `entries`, enough for ZipFile to read. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(header, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const ARCHIVES: Record<string, Record<string, string>> = {
  "NoliClientMobile.xcframework.zip": {
    "NoliClientMobile.xcframework/Info.plist": "plist",
    "NoliClientMobile.xcframework/ios-arm64/libnoli_client_mobile.a": "ios",
  },
  "noli-client-mobile-android.zip": {
    "jniLibs/arm64-v8a/libnoli_client_mobile.so": "arm64",
    "jniLibs/x86_64/libnoli_client_mobile.so": "x86",
  },
  "noli-client-mobile-bindings.zip": { "swift/NoliClientMobile.swift": "swift" },
  "noli-client-mobile-notices.zip": { "anyhow@1.0.0/LICENSE": "MIT" },
};
const VERSION = "0.2.0";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let scratch: string;
let mirror: string;
let files: Record<string, Buffer>;
let provenance: Buffer;

/** Writes a release mirror whose provenance pins everything; returns nothing, sets the globals. */
function writeRelease(mutate: (p: Record<string, unknown>) => void = () => undefined) {
  files = {};
  for (const [name, entries] of Object.entries(ARCHIVES)) files[name] = zip(entries);
  files["licenses.json"] = Buffer.from('{"schemaVersion":1,"entries":[],"texts":{}}');
  const record: Record<string, unknown> = {
    package: "noli-client-mobile",
    version: VERSION,
    tag: `client-mobile-v${VERSION}`,
    source: { commit: COMMIT },
    mobile_c_abi: 3,
    uniffi: "0.32.2",
    files: Object.entries(files).map(([name, bytes]) => ({
      name,
      size: bytes.length,
      sha256: sha256(bytes),
    })),
    contents: Object.fromEntries(
      Object.entries(ARCHIVES).map(([name, entries]) => [
        name,
        Object.entries(entries).map(([entry, text]) => ({
          path: entry,
          sha256: sha256(Buffer.from(text)),
        })),
      ]),
    ),
  };
  mutate(record);
  provenance = Buffer.from(JSON.stringify(record));
  mkdirSync(mirror, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) writeFileSync(path.join(mirror, name), bytes);
  writeFileSync(path.join(mirror, "provenance.json"), provenance);
}

async function pinned(): Promise<string> {
  const lock = await pin(
    VERSION,
    sha256(provenance),
    { kind: "mirror", dir: mirror },
    path.join(scratch, "pin-cache"),
  );
  const file = path.join(scratch, "lock.json");
  writeFileSync(file, JSON.stringify(lock));
  return file;
}

const fetchOnce = (lockFile: string, cache = path.join(scratch, "cache")) =>
  fetchRelease({
    source: { kind: "mirror", dir: mirror },
    cache,
    lockFile,
    link: path.join(scratch, "vendor", "client-mobile"),
    meshCoreAbi: 3,
  });

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "client-mobile-test-"));
  mirror = path.join(scratch, "mirror");
  writeRelease();
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe("the committed lock", () => {
  it("pins a tagged release at the Mesh Core lock's mobile_c_abi with every used file", () => {
    const lock = JSON.parse(readFileSync(LOCK_FILE, "utf8")) as ClientMobileLock;
    expect(() => checkLock(lock, 1)).not.toThrow();
    expect(lock.registry).toBe(REGISTRY + lock.version);
    expect(Object.keys(lock.files).sort()).toEqual([...USED_FILES].sort());
  });
});

describe("pin and fetch", () => {
  it("installs exactly the verified files behind an atomically switched symlink", async () => {
    const report = await fetchOnce(await pinned());
    expect(report).toMatch(/Verified and extracted noli-client-mobile 0\.2\.0 .*mobile_c_abi 3/);
    const link = path.join(scratch, "vendor", "client-mobile");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toContain(sha256(provenance));
    expect(readFileSync(path.join(link, "jniLibs/x86_64/libnoli_client_mobile.so"), "utf8")).toBe(
      "x86",
    );
    expect(readFileSync(path.join(link, "bindings/swift/NoliClientMobile.swift"), "utf8")).toBe(
      "swift",
    );
    expect(existsSync(path.join(link, "notices/anyhow@1.0.0/LICENSE"))).toBe(true);
  });

  it("refuses a provenance other than the one the caller pinned", async () => {
    await expect(
      pin(VERSION, "0".repeat(64), { kind: "mirror", dir: mirror }, path.join(scratch, "c")),
    ).rejects.toThrow(/provenance.json has SHA-256/);
  });

  it("refuses a changed file without installing anything", async () => {
    const lock = await pinned();
    writeFileSync(
      path.join(mirror, "noli-client-mobile-android.zip"),
      zip({ "jniLibs/x86_64/libnoli_client_mobile.so": "evil" }),
    );
    await expect(fetchOnce(lock)).rejects.toThrow(/noli-client-mobile-android.zip (is|has)/);
    expect(existsSync(path.join(scratch, "vendor", "client-mobile"))).toBe(false);
  });

  it("refuses an archive entry the provenance does not list, or an unsafe path", async () => {
    writeRelease((record) => {
      (record.contents as Record<string, unknown[]>)["noli-client-mobile-bindings.zip"] = [];
    });
    // pin verifies the whole release before it writes a lock.
    await expect(pinned()).rejects.toThrow(/which the provenance does not list/);
    expect(safeEntryPath("../x")).toBe(false);
    expect(safeEntryPath("/abs")).toBe(false);
    expect(safeEntryPath("a//b")).toBe(false);
    expect(safeEntryPath("jniLibs/x86_64/a.so")).toBe(true);
  });

  it("refuses a facade built for another Mesh Core ABI", async () => {
    const lock = JSON.parse(readFileSync(await pinned(), "utf8")) as ClientMobileLock;
    expect(() => checkLock(lock, 1)).toThrow(/needs mobile_c_abi 3; the pinned Mesh Core is 1/);
  });

  it("refuses a provenance that disagrees with the lock (another source commit)", async () => {
    const lockFile = await pinned();
    const lock = JSON.parse(readFileSync(lockFile, "utf8")) as ClientMobileLock;
    writeFileSync(lockFile, JSON.stringify({ ...lock, source_commit: "f".repeat(40) }));
    await expect(fetchOnce(lockFile)).rejects.toThrow(/source commit/);
  });

  it("treats a corrupt cache entry as an error, and offline uses only the verified cache", async () => {
    const lockFile = await pinned();
    const cache = path.join(scratch, "cache");
    await fetchOnce(lockFile, cache);
    const lock = JSON.parse(readFileSync(lockFile, "utf8")) as ClientMobileLock;
    await expect(
      fetchRelease({
        source: { kind: "cache" },
        cache,
        lockFile,
        link: path.join(scratch, "v2"),
        meshCoreAbi: 3,
      }),
    ).resolves.toMatch(/Verified/);
    writeFileSync(path.join(cache, lock.files["licenses.json"].sha256), "corrupt");
    await expect(fetchOnce(lockFile, cache)).rejects.toThrow(/cached licenses.json/);
    await expect(
      fetchRelease({
        source: { kind: "cache" },
        cache: path.join(scratch, "empty"),
        lockFile,
        link: path.join(scratch, "v3"),
        meshCoreAbi: 3,
      }),
    ).rejects.toThrow(/not in the verified cache/);
  });
});

describe("downloads", () => {
  it("prefers files on disk, then the cache, then the public release", () => {
    expect(resolveSource("/m", true)).toEqual({ kind: "mirror", dir: "/m" });
    expect(resolveSource(undefined, true)).toEqual({ kind: "cache" });
    expect(resolveSource(undefined, false)).toEqual({ kind: "registry" });
  });

  it("pins and fetches anonymously, following GitHub's redirect to its object store", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher: Fetch = async (url, init) => {
      seen.push({ url, init });
      const name = new URL(url).pathname.split("/").pop()!;
      if (url.startsWith(REGISTRY)) {
        return new Response(null, {
          status: 302,
          headers: { location: `https://release-assets.githubusercontent.com/${name}?sig=x` },
        });
      }
      return new Response(new Uint8Array(name === "provenance.json" ? provenance : files[name]!));
    };
    const lock = await pin(
      VERSION,
      sha256(provenance),
      { kind: "registry" },
      path.join(scratch, "c"),
      fetcher,
    );
    expect(lock.registry).toBe(`${REGISTRY}${VERSION}`);
    const lockFile = path.join(scratch, "lock.json");
    writeFileSync(lockFile, JSON.stringify(lock));
    await fetchRelease({
      source: { kind: "registry" },
      cache: path.join(scratch, "c2"),
      lockFile,
      link: path.join(scratch, "v"),
      meshCoreAbi: 3,
      fetch: fetcher,
    });
    const registry = seen.filter((entry) => entry.url.startsWith(REGISTRY));
    // pin reads provenance.json, then its verifying fetch and the second fetch
    // (an empty cache) each download provenance.json and every used file.
    expect(registry).toHaveLength(1 + 2 * (USED_FILES.length + 1));
    expect(seen.every((entry) => entry.init.headers === undefined)).toBe(true);
    expect(seen.every((entry) => entry.init.redirect === "manual")).toBe(true);
  });

  it("refuses a redirect off the allowed hosts or to plain HTTP, without printing its query", async () => {
    for (const location of [
      "https://objects.example/licenses.json?sig=secret",
      "http://release-assets.githubusercontent.com/licenses.json?sig=secret",
    ]) {
      const requested: string[] = [];
      const fetcher: Fetch = async (url) => {
        requested.push(url);
        return new Response(null, { status: 302, headers: { location } });
      };
      const failure = download(fetcher, `${REGISTRY}${VERSION}/licenses.json`, 10);
      await expect(failure).rejects.toThrow(/refusing to download from/);
      await expect(failure).rejects.not.toThrow(/secret/);
      expect(requested).toEqual([`${REGISTRY}${VERSION}/licenses.json`]);
    }
    await expect(
      download(async () => new Response("x"), "https://example.com/a", 10),
    ).rejects.toThrow(/refusing to download from https:\/\/example\.com\/a/);
  });

  it("refuses a body over the pinned size and endless redirects", async () => {
    const url = `${REGISTRY}${VERSION}/licenses.json`;
    await expect(download(async () => new Response("four"), url, 3)).rejects.toThrow(
      /more than the pinned 3 bytes/,
    );
    const loop: Fetch = async () => new Response(null, { status: 302, headers: { location: url } });
    await expect(download(loop, url, 3)).rejects.toThrow(/redirected more than 5 times/);
  });

  it("stops reading an oversized streaming body as soon as it passes the limit", async () => {
    const url = `${REGISTRY}${VERSION}/licenses.json?sig=secret`;
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(4));
          if (pulled === 1000) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const failure = download(async () => new Response(body), url, 10);
    await expect(failure).rejects.toThrow(/more than the pinned 10 bytes/);
    await expect(failure).rejects.not.toThrow(/secret/);
    expect(cancelled).toBe(true);
    // The third 4-byte chunk crosses the limit; a runtime may pull one more
    // ahead (Response wraps the stream), never the rest of the 1000.
    expect(pulled).toBeGreaterThanOrEqual(3);
    expect(pulled).toBeLessThanOrEqual(4);
    // Exactly the limit is accepted.
    await expect(
      download(async () => new Response(new Uint8Array(10)), url, 10),
    ).resolves.toHaveLength(10);
  });
});
