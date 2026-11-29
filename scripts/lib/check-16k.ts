import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

import { androidHome, run, type Env } from "./process";

/** Android 15+ devices may run 16 KiB pages; every LOAD segment must allow that. */
export const PAGE_ALIGN_16K = 0x4000;

/** Native libraries the package manager installs: `lib/<abi>/<name>.so`, nothing nested. */
const NATIVE_LIBRARY = /^lib\/([^/]+)\/([^/]+\.so)$/;

// ---------------------------------------------------------------------------
// llvm-readelf -lW parsing

/**
 * Returns the Align value of every LOAD program header in `llvm-readelf -lW`
 * output, in file order. An ELF without program headers yields [].
 */
export function parseLoadAlignments(readelfOutput: string): number[] {
  const aligns: number[] = [];
  let inProgramHeaders = false;
  for (const line of readelfOutput.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "Program Headers:") {
      inProgramHeaders = true;
      continue;
    }
    if (!inProgramHeaders) continue;
    if (trimmed === "") break;
    const fields = trimmed.split(/\s+/);
    if (fields[0] !== "LOAD") continue;
    // Flags may contain spaces ("R E"), so Align is read from the end.
    const align = fields[fields.length - 1] ?? "";
    if (fields.length < 8 || !/^0x[0-9a-f]+$/i.test(align)) {
      throw new Error(`Unrecognised LOAD program header: ${trimmed}`);
    }
    aligns.push(Number.parseInt(align.slice(2), 16));
  }
  return aligns;
}

// ---------------------------------------------------------------------------
// Decision logic

export interface LibraryInput {
  /** Zip entry name, `lib/<abi>/<name>.so`. */
  readonly entry: string;
  /** LOAD alignments from readelf, or the error that prevented reading them. */
  readonly loadAligns: readonly number[] | { readonly error: string };
}

export interface ZipalignInput {
  readonly ok: boolean;
  /** Entries zipalign reported as BAD (verbatim lines). */
  readonly badEntries: readonly string[];
}

export interface LibraryResult {
  readonly abi: string;
  readonly library: string;
  readonly minLoadAlign: number | null;
  readonly failure: string | null;
}

export interface ApkResult {
  readonly apk: string;
  readonly libraries: readonly LibraryResult[];
  readonly zipalign: ZipalignInput;
  readonly failures: readonly string[];
}

export function assessLibrary(input: LibraryInput): LibraryResult {
  const match = NATIVE_LIBRARY.exec(input.entry);
  if (!match) throw new Error(`Not a native library entry: ${input.entry}`);
  const abi = match[1] ?? "";
  const library = match[2] ?? "";
  if ("error" in input.loadAligns) {
    return {
      abi,
      library,
      minLoadAlign: null,
      failure: `${input.entry}: ${input.loadAligns.error}`,
    };
  }
  const aligns = input.loadAligns;
  if (aligns.length === 0) {
    return {
      abi,
      library,
      minLoadAlign: null,
      failure: `${input.entry}: no LOAD program headers`,
    };
  }
  const minLoadAlign = Math.min(...aligns);
  const failure =
    minLoadAlign < PAGE_ALIGN_16K
      ? `${input.entry}: LOAD align ${hex(minLoadAlign)} < ${hex(PAGE_ALIGN_16K)}`
      : null;
  return { abi, library, minLoadAlign, failure };
}

export function assessApk(
  apk: string,
  libraries: readonly LibraryInput[],
  zipalign: ZipalignInput,
): ApkResult {
  const results = libraries.map(assessLibrary);
  const failures: string[] = [];
  if (results.length === 0) failures.push("no lib/<abi>/*.so entries found");
  for (const result of results) if (result.failure) failures.push(result.failure);
  if (!zipalign.ok) {
    const detail = zipalign.badEntries.length > 0 ? `: ${zipalign.badEntries.join("; ")}` : "";
    failures.push(`zipalign -c -P 16 -v 4 failed${detail}`);
  }
  return { apk, libraries: results, zipalign, failures };
}

export function hex(value: number): string {
  return `0x${value.toString(16)}`;
}

// ---------------------------------------------------------------------------
// Report

export function formatReport(results: readonly ApkResult[]): string {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(result.apk);
    const rows = [
      ["ABI", "LIBRARY", "MIN LOAD ALIGN", "RESULT"],
      ...result.libraries.map((lib) => [
        lib.abi,
        lib.library,
        lib.minLoadAlign === null ? "-" : hex(lib.minLoadAlign),
        lib.failure === null ? "ok" : "FAIL",
      ]),
    ];
    const widths = [0, 1, 2].map((column) =>
      Math.max(...rows.map((row) => (row[column] ?? "").length)),
    );
    for (const row of rows) {
      const cells = row.map((cell, column) => cell.padEnd(widths[column] ?? 0));
      lines.push(`  ${cells.join("  ").trimEnd()}`);
    }
    lines.push(`  zipalign -c -P 16 -v 4: ${result.zipalign.ok ? "ok" : "FAIL"}`);
    for (const failure of result.failures) lines.push(`  FAIL ${failure}`);
    lines.push("");
  }
  const libraryCount = results.reduce((sum, result) => sum + result.libraries.length, 0);
  const failed = results.filter((result) => result.failures.length > 0);
  lines.push(
    `Summary: ${results.length} APK(s), ${libraryCount} librar${libraryCount === 1 ? "y" : "ies"}, ` +
      `${failed.length} APK(s) failed${failed.length > 0 ? `: ${failed.map((r) => r.apk).join(", ")}` : ""}`,
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Tool resolution

export interface Tools {
  readonly readelf: string;
  readonly zipalign: string;
}

/** Orders `30.0.16248370` / `36.0.0` / `36.0.0-rc1` style directory names; null if not a version. */
export function compareVersionNames(a: string, b: string): number {
  const parse = (name: string) => {
    const match = /^(\d+(?:\.\d+)*)(.*)$/.exec(name);
    if (!match) return null;
    return { parts: (match[1] ?? "").split(".").map(Number), suffix: match[2] ?? "" };
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) throw new Error(`Not a version directory: ${left ? b : a}`);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  // A release sorts after its pre-releases (`36.0.0` > `36.0.0-rc1`).
  if (left.suffix === right.suffix) return 0;
  if (left.suffix === "") return 1;
  if (right.suffix === "") return -1;
  return left.suffix < right.suffix ? -1 : 1;
}

export function newestVersionDir(parent: string, what: string): string {
  if (!existsSync(parent)) throw new Error(`${what} not found: ${parent} does not exist`);
  const versions = readdirSync(parent).filter((name) => /^\d+(\.\d+)*/.test(name));
  if (versions.length === 0) throw new Error(`${what} not found: no versions in ${parent}`);
  versions.sort(compareVersionNames);
  return path.join(parent, versions[versions.length - 1] ?? "");
}

/** NDK prebuilt host tag. The macOS NDK ships universal binaries under darwin-x86_64. */
export function ndkHostTag(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "darwin-x86_64";
  if (platform === "linux") return "linux-x86_64";
  throw new Error(`No Android NDK host tag for platform ${platform}`);
}

export function resolveNdk(env: Env = process.env): string {
  const explicit = env.ANDROID_NDK_HOME;
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`ANDROID_NDK_HOME does not exist: ${explicit}`);
    return explicit;
  }
  return newestVersionDir(path.join(androidHome(env), "ndk"), "Android NDK");
}

export function ndkToolchainBin(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(resolveNdk(env), "toolchains", "llvm", "prebuilt", ndkHostTag(platform), "bin");
}

export function resolveTools(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): Tools {
  const readelf = path.join(ndkToolchainBin(env, platform), "llvm-readelf");
  if (!existsSync(readelf)) throw new Error(`llvm-readelf not found: ${readelf}`);

  let zipalign = env.ZIPALIGN;
  if (zipalign) {
    if (!existsSync(zipalign)) throw new Error(`ZIPALIGN does not exist: ${zipalign}`);
  } else {
    const buildTools = newestVersionDir(path.join(androidHome(env), "build-tools"), "build-tools");
    zipalign = path.join(buildTools, "zipalign");
    if (!existsSync(zipalign)) throw new Error(`zipalign not found: ${zipalign}`);
  }
  return { readelf, zipalign };
}

// ---------------------------------------------------------------------------
// Zip reading. Parsed here rather than via `unzip` so the check needs no tool
// beyond the SDK, entry names are matched exactly (unzip treats arguments as
// wildcards whose `*` crosses `/`), and binary data never passes through a
// text pipe. APKs are capped well below 4 GiB, so ZIP64 is rejected.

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
const STORED = 0;
const DEFLATED = 8;

function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, position);
  if (read !== length) throw new Error(`Truncated zip: wanted ${length} bytes at ${position}`);
  return buffer;
}

export class ZipFile {
  private readonly fd: number;
  readonly entries: readonly ZipEntry[];

  constructor(readonly file: string) {
    this.fd = openSync(file, "r");
    try {
      this.entries = this.readCentralDirectory();
    } catch (error) {
      closeSync(this.fd);
      throw error;
    }
  }

  close(): void {
    closeSync(this.fd);
  }

  private readCentralDirectory(): ZipEntry[] {
    const size = fstatSync(this.fd).size;
    const tailLength = Math.min(size, 22 + 0xffff);
    if (tailLength < 22) throw new Error(`${this.file} is not a zip file`);
    const tail = readAt(this.fd, size - tailLength, tailLength);
    let eocd = -1;
    for (let offset = tailLength - 22; offset >= 0; offset -= 1) {
      if (tail.readUInt32LE(offset) === EOCD_SIGNATURE) {
        eocd = offset;
        break;
      }
    }
    if (eocd < 0) throw new Error(`${this.file} is not a zip file (no end of central directory)`);
    const count = tail.readUInt16LE(eocd + 10);
    const directorySize = tail.readUInt32LE(eocd + 12);
    const directoryOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new Error(`${this.file} is a ZIP64 archive, which APKs never are`);
    }
    const directory = readAt(this.fd, directoryOffset, directorySize);
    const entries: ZipEntry[] = [];
    let offset = 0;
    for (let index = 0; index < count; index += 1) {
      if (directory.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
        throw new Error(`${this.file}: corrupt central directory entry ${index}`);
      }
      const nameLength = directory.readUInt16LE(offset + 28);
      const extraLength = directory.readUInt16LE(offset + 30);
      const commentLength = directory.readUInt16LE(offset + 32);
      entries.push({
        method: directory.readUInt16LE(offset + 10),
        crc: directory.readUInt32LE(offset + 16),
        compressedSize: directory.readUInt32LE(offset + 20),
        uncompressedSize: directory.readUInt32LE(offset + 24),
        localHeaderOffset: directory.readUInt32LE(offset + 42),
        name: directory.toString("utf8", offset + 46, offset + 46 + nameLength),
      });
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  }

  read(entry: ZipEntry): Buffer {
    const header = readAt(this.fd, entry.localHeaderOffset, 30);
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new Error(`${this.file}: corrupt local header for ${entry.name}`);
    }
    const dataOffset =
      entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const raw = readAt(this.fd, dataOffset, entry.compressedSize);
    let data: Buffer;
    if (entry.method === STORED) data = raw;
    else if (entry.method === DEFLATED) data = inflateRawSync(raw);
    else throw new Error(`${entry.name}: unsupported compression method ${entry.method}`);
    if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc) {
      throw new Error(`${entry.name}: size or CRC mismatch`);
    }
    return data;
  }
}

// ---------------------------------------------------------------------------
// Checks against real files

export function readLoadAlignments(readelf: string, file: string): number[] | { error: string } {
  const result = run(readelf, ["-lW", file]);
  if (result.status !== 0) {
    return { error: `llvm-readelf failed: ${(result.stderr || result.stdout).trim()}` };
  }
  try {
    return parseLoadAlignments(result.stdout);
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export function checkZipalign(zipalign: string, apk: string): ZipalignInput {
  const result = run(zipalign, ["-c", "-P", "16", "-v", "4", apk]);
  const output = `${result.stdout}\n${result.stderr}`;
  const badEntries = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\(BAD/.test(line));
  if (result.status !== 0 && badEntries.length === 0) {
    const detail = output.trim();
    return { ok: false, badEntries: detail ? [detail] : [] };
  }
  return { ok: result.status === 0, badEntries };
}

export function checkApk(apk: string, tools: Tools): ApkResult {
  const zip = new ZipFile(apk);
  let workDir: string | undefined;
  try {
    workDir = mkdtempSync(path.join(os.tmpdir(), "noli-check-16k-"));
    const libraryDir = workDir;
    const libraries = zip.entries
      .filter((entry) => NATIVE_LIBRARY.test(entry.name))
      .map((entry, index): LibraryInput => {
        let data: Buffer;
        try {
          data = zip.read(entry);
        } catch (error) {
          return { entry: entry.name, loadAligns: { error: (error as Error).message } };
        }
        const file = path.join(libraryDir, `${index}.so`);
        writeFileSync(file, data);
        return { entry: entry.name, loadAligns: readLoadAlignments(tools.readelf, file) };
      });
    return assessApk(apk, libraries, checkZipalign(tools.zipalign, apk));
  } finally {
    zip.close();
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }
}

export interface MainOptions {
  readonly env?: Env;
  readonly platform?: NodeJS.Platform;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

const USAGE = "Usage: bun scripts/check-16k.ts <apk>...";

/** Checks every APK; returns the process exit code (0 only when every check passed). */
export function main(argv: readonly string[], options: MainOptions = {}): number {
  const stdout = options.stdout ?? ((text: string) => console.log(text));
  const stderr = options.stderr ?? ((text: string) => console.error(text));
  if (argv.length === 0 || argv.some((arg) => arg === "-h" || arg === "--help")) {
    stderr(USAGE);
    return argv.length === 0 ? 1 : 0;
  }
  let tools: Tools;
  try {
    tools = resolveTools(options.env ?? process.env, options.platform ?? process.platform);
  } catch (error) {
    stderr(`check-16k: ${(error as Error).message}`);
    return 1;
  }
  const results: ApkResult[] = [];
  for (const apk of argv) {
    if (!existsSync(apk)) {
      stderr(`check-16k: APK not found: ${apk}`);
      return 1;
    }
    try {
      results.push(checkApk(apk, tools));
    } catch (error) {
      stderr(`check-16k: ${apk}: ${(error as Error).message}`);
      return 1;
    }
  }
  stdout(formatReport(results));
  return results.every((result) => result.failures.length === 0) ? 0 : 1;
}
