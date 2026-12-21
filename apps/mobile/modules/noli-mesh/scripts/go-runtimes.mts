// oxlint-disable effecttsgo/node-builtin-import -- A build check node runs on built apps.
/**
 * Mesh Core's link rule (its mobile manifest's `link.single_go_runtime`): an app holds exactly one
 * Go runtime, Mesh Core's. libtailscale, TailscaleKit, gomobile or any other Go library beside it
 * would start a second runtime in the process. A promotion gate (section 10.5 of PORT-PLAN.md):
 *   node apps/mobile/modules/noli-mesh/scripts/go-runtimes.mts [--abis a,b] <app.apk | app.aab | App.app>...
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

/**
 * Every Go binary since Go 1.13 (executables, c-shared and c-archive builds, and so every image
 * they are linked into) carries one build-info blob that starts with this; stripping keeps it.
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
  /** In the image, or the most in any one slice of a universal Mach-O. */
  readonly goRuntimes: number;
  /** A universal Mach-O's count per architecture slice: each slice is its own image. */
  readonly slices?: ReadonlyArray<number>;
}

/**
 * APK: per ABI, exactly one native library carries a Go runtime, it carries one, and it is Mesh
 * Core's. `abis`: the ABIs it must hold. Answers the problems found, none when it holds.
 */
export function assessApk(
  counts: ReadonlyArray<BinaryCount>,
  abis: ReadonlyArray<string> = [],
): string[] {
  const problems: string[] = [];
  const byAbi = new Map<string, BinaryCount[]>();
  for (const count of counts) {
    // A bundle's metadata (the libraries' debug symbols) goes to Play, never to a device.
    if (count.name.startsWith("BUNDLE-METADATA/")) continue;
    // An Android App Bundle keeps the base module's libraries under base/lib/<abi>/.
    const match = /^(?:base\/)?lib\/([^/]+)\/([^/]+)$/.exec(count.name);
    if (match === null) {
      if (count.goRuntimes > 0) problems.push(`${count.name}: a Go runtime outside lib/<abi>/`);
      continue;
    }
    const abi = match[1]!;
    const libraries = byAbi.get(abi);
    if (libraries === undefined) byAbi.set(abi, [count]);
    else libraries.push(count);
  }
  if (byAbi.size === 0) problems.push("no native libraries: Mesh Core is not packaged");
  for (const abi of abis) {
    if (!byAbi.has(abi)) problems.push(`${abi}: missing from the APK`);
  }
  for (const [abi, libraries] of byAbi) {
    const withGo = libraries.filter((library) => library.goRuntimes > 0);
    const names = withGo.map((library) => NodePath.posix.basename(library.name));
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
 * iOS app bundle: Mesh Core is a static c-archive, so the one Go runtime is in the app executable,
 * once in each architecture slice, and nowhere else: no framework, dylib or app extension (the
 * share extension never loads it).
 */
export function assessIosApp(executable: string, counts: ReadonlyArray<BinaryCount>): string[] {
  const main = counts.find((count) => count.name === executable);
  const problems = counts
    .filter((count) => count.name !== executable && count.goRuntimes > 0)
    .map((count) => `${count.name}: a second Go runtime outside the app executable`);
  const slices = main === undefined ? [0] : (main.slices ?? [main.goRuntimes]);
  if (slices.some((slice) => slice === 0)) {
    problems.push(`${executable}: Mesh Core's Go runtime is not linked`);
  } else if (main !== undefined && main.goRuntimes > 1) {
    problems.push(`${executable}: ${main.goRuntimes} Go runtimes linked`);
  }
  return problems;
}

// Read here rather than with `unzip`, so entry names are matched exactly and binary data never
// passes through a text pipe. APKs stay well below 4 GiB, so ZIP64 is refused.
export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  for (let done = 0; done < length;) {
    const read = NodeFS.readSync(fd, buffer, done, length - done, position + done);
    if (read === 0) throw new Error(`truncated zip: wanted ${length} bytes at ${position}`);
    done += read;
  }
  return buffer;
}

function centralDirectory(fd: number, file: string): ZipEntry[] {
  const size = NodeFS.fstatSync(fd).size;
  const tailLength = Math.min(size, 22 + 0xffff);
  if (tailLength < 22) throw new Error(`${file} is not a zip file`);
  const tail = readAt(fd, size - tailLength, tailLength);
  let eocd = -1;
  for (let offset = tailLength - 22; offset >= 0; offset -= 1) {
    // The record's comment runs to the end of the file: a signature inside a comment is not it.
    if (
      tail.readUInt32LE(offset) === EOCD_SIGNATURE &&
      offset + 22 + tail.readUInt16LE(offset + 20) === tailLength
    ) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error(`${file} is not a zip file (no end of central directory)`);
  const count = tail.readUInt16LE(eocd + 10);
  const directorySize = tail.readUInt32LE(eocd + 12);
  const directoryOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new Error(`${file} is a ZIP64 archive, which an APK never is`);
  }
  const directory = readAt(fd, directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    if (directory.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error(`${file}: corrupt central directory entry ${index}`);
    }
    const nameLength = directory.readUInt16LE(offset + 28);
    entries.push({
      method: directory.readUInt16LE(offset + 10),
      crc: directory.readUInt32LE(offset + 16),
      compressedSize: directory.readUInt32LE(offset + 20),
      uncompressedSize: directory.readUInt32LE(offset + 24),
      localHeaderOffset: directory.readUInt32LE(offset + 42),
      name: directory.toString("utf8", offset + 46, offset + 46 + nameLength),
    });
    offset +=
      46 + nameLength + directory.readUInt16LE(offset + 30) + directory.readUInt16LE(offset + 32);
  }
  return entries;
}

/** Where an entry's stored or compressed bytes start, after its local header and padding. */
function dataOffset(fd: number, file: string, entry: ZipEntry): number {
  const header = readAt(fd, entry.localHeaderOffset, 30);
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new Error(`${file}: corrupt local header for ${entry.name}`);
  }
  return entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
}

function readEntry(fd: number, file: string, entry: ZipEntry): Buffer {
  const raw = readAt(fd, dataOffset(fd, file, entry), entry.compressedSize);
  let data: Buffer;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) data = NodeZlib.inflateRawSync(raw);
  else throw new Error(`${entry.name}: unsupported compression method ${entry.method}`);
  if (data.length !== entry.uncompressedSize || NodeZlib.crc32(data) !== entry.crc) {
    throw new Error(`${entry.name}: size or CRC mismatch`);
  }
  return data;
}

/** An APK or App Bundle, read entry by entry; the 16 KB page check shares it. */
export interface ZipFile {
  readonly entries: ReadonlyArray<ZipEntry>;
  dataOffset(entry: ZipEntry): number;
  read(entry: ZipEntry): Buffer;
  close(): void;
}

export function openZip(file: string): ZipFile {
  const fd = NodeFS.openSync(file, "r");
  try {
    const entries = centralDirectory(fd, file).filter((entry) => !entry.name.endsWith("/"));
    return {
      entries,
      dataOffset: (entry) => dataOffset(fd, file, entry),
      read: (entry) => readEntry(fd, file, entry),
      close: () => NodeFS.closeSync(fd),
    };
  } catch (error) {
    NodeFS.closeSync(fd);
    throw error;
  }
}

/**
 * Every file of an APK, with its Go runtimes: a Go binary under another name or in assets counts
 * as much as a library.
 */
export function countApk(apk: string): BinaryCount[] {
  const zip = openZip(apk);
  try {
    return zip.entries.map((entry) => ({
      name: entry.name,
      goRuntimes: countGoRuntimes(zip.read(entry)),
    }));
  } finally {
    zip.close();
  }
}

// Mach-O (64-bit) and universal binaries, in either byte order.
const MACH_O_MAGICS = new Set([
  0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;

/** A file's first four bytes, big-endian, read without reading the rest. */
function magicOf(file: string): number {
  const fd = NodeFS.openSync(file, "r");
  try {
    return readAt(fd, 0, 4).readUInt32BE(0);
  } finally {
    NodeFS.closeSync(fd);
  }
}

/** A universal binary's Go runtimes per architecture slice, or none for a thin one. */
function sliceCounts(bytes: Buffer): number[] | undefined {
  const magic = bytes.readUInt32BE(0);
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) return undefined;
  const wide = magic === FAT_MAGIC_64;
  const slices: number[] = [];
  for (let index = 0; index < bytes.readUInt32BE(4); index += 1) {
    const at = 8 + index * (wide ? 32 : 20);
    const offset = wide ? Number(bytes.readBigUInt64BE(at + 8)) : bytes.readUInt32BE(at + 8);
    const size = wide ? Number(bytes.readBigUInt64BE(at + 16)) : bytes.readUInt32BE(at + 12);
    slices.push(countGoRuntimes(bytes.subarray(offset, offset + size)));
  }
  return slices;
}

/** Every Mach-O file in the bundle, by its magic, relative to it, with its Go runtimes. */
export function countIosApp(app: string): BinaryCount[] {
  const counts: BinaryCount[] = [];
  const walk = (directory: string) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
      const file = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(file);
      } else if (entry.isFile() && NodeFS.statSync(file).size >= 8) {
        if (!MACH_O_MAGICS.has(magicOf(file))) continue;
        const bytes = NodeFS.readFileSync(file);
        const name = NodePath.relative(app, file);
        const slices = sliceCounts(bytes);
        counts.push(
          slices === undefined
            ? { name, goRuntimes: countGoRuntimes(bytes) }
            : { name, goRuntimes: Math.max(0, ...slices), slices },
        );
      }
    }
  };
  walk(app);
  return counts;
}

/**
 * The app's executable: the one Mach-O at the bundle's top level (frameworks and extensions sit
 * in folders), or else the bundle's own name, as Xcode names it by default.
 */
export function iosExecutable(app: string, counts: ReadonlyArray<BinaryCount>): string {
  const top = counts.filter((count) => !count.name.includes(NodePath.sep));
  return top.length === 1 ? top[0]!.name : NodePath.basename(app, ".app");
}

const USAGE =
  "Usage: node apps/mobile/modules/noli-mesh/scripts/go-runtimes.mts [--abis a,b] <app.apk | app.aab | App.app>...";

export function main(argv: ReadonlyArray<string>): number {
  const args = [...argv];
  let abis: string[] = [];
  const flag = args.indexOf("--abis");
  if (flag !== -1) {
    abis = (args[flag + 1] ?? "").split(",").filter((abi) => abi !== "");
    if (abis.length === 0) {
      console.error(`--abis needs a comma-separated list\n${USAGE}`);
      return 2;
    }
    args.splice(flag, 2);
  }
  if (args.length === 0) {
    console.error(USAGE);
    return 2;
  }
  let failed = false;
  for (const target of args) {
    const app = target.replace(/\/$/, "");
    const android = target.endsWith(".apk") || target.endsWith(".aab");
    if (!android && !app.endsWith(".app")) {
      console.error(`${target}: not an .apk, .aab or .app\n${USAGE}`);
      return 2;
    }
    let counts: BinaryCount[];
    let problems: string[];
    try {
      counts = android ? countApk(target) : countIosApp(app);
      problems = android
        ? assessApk(counts, abis)
        : assessIosApp(iosExecutable(app, counts), counts);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${target}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const carriers = counts
      .filter((count) => count.goRuntimes > 0 && !count.name.startsWith("BUNDLE-METADATA/"))
      .map((count) => count.name);
    if (problems.length === 0) {
      console.log(`PASS ${target}: one Go runtime per image (${carriers.join(", ")})`);
    } else {
      failed = true;
      console.error(`FAIL ${target}:\n  ${problems.join("\n  ")}`);
    }
  }
  return failed ? 1 : 0;
}

// Run as a script (paths compared through symlinks, such as macOS's /tmp).
if (
  process.argv[1] !== undefined &&
  NodeFS.realpathSync(process.argv[1]) ===
    NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
) {
  process.exitCode = main(process.argv.slice(2));
}
