/**
 * Android 15 and later may run with 16 KB memory pages, and Play refuses an update targeting
 * them whose native libraries can't load there. A promotion gate (section 10.5 of PORT-PLAN.md):
 *   node apps/mobile/scripts/check-16k.mts <app.apk | app.aab>...
 */
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { openZip } from "../modules/noli-mesh/scripts/go-runtimes.mts";

export const PAGE_16K = 0x4000;

/** Native libraries: `lib/<abi>/<name>.so` in an APK, under any module in an App Bundle. */
const NATIVE_LIBRARY = /^(?:[^/]+\/)?lib\/[^/]+\/[^/]+\.so$/;

const PT_LOAD = 1;

/** The alignment of each LOAD segment of an ELF shared library, in file order. */
export function loadAlignments(elf: Buffer): number[] {
  if (elf.length < 52 || elf.readUInt32BE(0) !== 0x7f454c46) throw new Error("not an ELF file");
  const wide = elf[4] === 2;
  if (elf[4] !== 1 && !wide) throw new Error(`unknown ELF class ${String(elf[4])}`);
  if (elf[5] !== 1) throw new Error("not a little-endian ELF file");
  if (wide && elf.length < 64) throw new Error("truncated ELF header");
  const phoff = wide ? Number(elf.readBigUInt64LE(32)) : elf.readUInt32LE(28);
  const entrySize = elf.readUInt16LE(wide ? 54 : 42);
  const count = elf.readUInt16LE(wide ? 56 : 44);
  if (entrySize !== (wide ? 56 : 32))
    throw new Error(`unexpected program header size ${entrySize}`);
  if (phoff + entrySize * count > elf.length) throw new Error("program headers past the end");
  const alignments: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const at = phoff + index * entrySize;
    if (elf.readUInt32LE(at) !== PT_LOAD) continue;
    alignments.push(wide ? Number(elf.readBigUInt64LE(at + 48)) : elf.readUInt32LE(at + 28));
  }
  return alignments;
}

const hex = (value: number) => `0x${value.toString(16)}`;

/**
 * The problems of one APK or App Bundle: a library with a LOAD segment aligned below 16 KB, or,
 * in an APK, a library stored uncompressed whose bytes don't start on a 16 KB boundary (the
 * system maps those in place). A bundle's libraries are aligned by Play when it builds the APKs.
 */
export function assessPackage(file: string): { libraries: number; problems: string[] } {
  const zip = openZip(file);
  try {
    const problems: string[] = [];
    let libraries = 0;
    for (const entry of zip.entries) {
      if (!NATIVE_LIBRARY.test(entry.name)) continue;
      libraries += 1;
      let alignments: number[];
      try {
        alignments = loadAlignments(zip.read(entry));
      } catch (error) {
        problems.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (alignments.length === 0) problems.push(`${entry.name}: no LOAD segments`);
      const lowest = Math.min(...alignments);
      if (lowest < PAGE_16K) {
        problems.push(
          `${entry.name}: LOAD segment aligned to ${hex(lowest)}, below ${hex(PAGE_16K)}`,
        );
      }
      const start = file.endsWith(".apk") && entry.method === 0 ? zip.dataOffset(entry) : 0;
      if (start % PAGE_16K !== 0) {
        problems.push(`${entry.name}: stored at offset ${hex(start)}, not on a 16 KB boundary`);
      }
    }
    if (libraries === 0) problems.push("no native libraries");
    return { libraries, problems };
  } finally {
    zip.close();
  }
}

export function main(argv: ReadonlyArray<string>): number {
  if (argv.length === 0 || argv.some((file) => !/\.(apk|aab)$/.test(file))) {
    console.error("usage: node apps/mobile/scripts/check-16k.mts <app.apk | app.aab>...");
    return 2;
  }
  let failed = false;
  for (const file of argv) {
    let result: { libraries: number; problems: string[] };
    try {
      result = assessPackage(file);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${file}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const { libraries, problems } = result;
    if (problems.length === 0) {
      console.log(`PASS ${file}: ${libraries} native libraries load with 16 KB pages`);
    } else {
      failed = true;
      console.error(`FAIL ${file}:\n  ${problems.join("\n  ")}`);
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
