import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { PAGE_16K, assessPackage, loadSegments } from "./check-16k.mts";

/** A 64-bit little-endian ELF with one program header per segment, LOAD unless noted. */
function elf64(
  segments: ReadonlyArray<{ align: number; load?: boolean; offset?: number; vaddr?: number }>,
): Buffer {
  const header = Buffer.alloc(64);
  header.writeUInt32BE(0x7f454c46, 0);
  header[4] = 2;
  header[5] = 1;
  header.writeBigUInt64LE(64n, 32);
  header.writeUInt16LE(56, 54);
  header.writeUInt16LE(segments.length, 56);
  const programs = segments.map(({ align, load, offset = 0, vaddr = 0 }) => {
    const program = Buffer.alloc(56);
    program.writeUInt32LE(load === false ? 2 : 1, 0);
    program.writeBigUInt64LE(BigInt(offset), 8);
    program.writeBigUInt64LE(BigInt(vaddr), 16);
    program.writeBigUInt64LE(BigInt(align), 48);
    return program;
  });
  return Buffer.concat([header, ...programs]);
}

/** A 32-bit little-endian ELF with one LOAD segment of this alignment. */
function elf32(align: number): Buffer {
  const header = Buffer.alloc(52);
  header.writeUInt32BE(0x7f454c46, 0);
  header[4] = 1;
  header[5] = 1;
  header.writeUInt32LE(52, 28);
  header.writeUInt16LE(32, 42);
  header.writeUInt16LE(1, 44);
  const program = Buffer.alloc(32);
  program.writeUInt32LE(1, 0);
  program.writeUInt32LE(align, 28);
  return Buffer.concat([header, program]);
}

/**
 * A zip whose entries start `padding` bytes after their local header and name, stored, or
 * deflated when `deflate` is set.
 */
function writeZip(
  file: string,
  entries: Record<string, Buffer>,
  padding = 0,
  deflate = false,
): void {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, "utf8");
    const body = deflate ? NodeZlib.deflateRawSync(data) : data;
    const fields = (header: Buffer, at: number) => {
      header.writeUInt16LE(deflate ? 8 : 0, at);
      header.writeUInt32LE(NodeZlib.crc32(data), at + 6);
      header.writeUInt32LE(body.length, at + 10);
      header.writeUInt32LE(data.length, at + 14);
      header.writeUInt16LE(nameBytes.length, at + 18);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    fields(local, 8);
    local.writeUInt16LE(padding, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    fields(central, 10);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, Buffer.alloc(padding), body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + padding + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  NodeFS.writeFileSync(file, Buffer.concat([...locals, directory, end]));
}

let scratch: string;
beforeEach(() => {
  scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-16k-"));
});
afterEach(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

describe("loadSegments", () => {
  it("reads every LOAD segment and nothing else", () => {
    expect(
      loadSegments(
        elf64([
          { align: PAGE_16K, offset: 0x4000, vaddr: 0x8000 },
          { align: 8, load: false },
          { align: 0x1000 },
        ]),
      ),
    ).toEqual([
      { align: PAGE_16K, offset: 0x4000, vaddr: 0x8000 },
      { align: 0x1000, offset: 0, vaddr: 0 },
    ]);
    expect(loadSegments(elf32(0x1000))).toEqual([{ align: 0x1000, offset: 0, vaddr: 0 }]);
    expect(() =>
      loadSegments(Buffer.from("not an elf, long enough to read a header from it at all")),
    ).toThrow("not an ELF file");
    const stride = elf64([{ align: PAGE_16K }]);
    stride.writeUInt16LE(64, 54);
    expect(() => loadSegments(stride)).toThrow("unexpected program header size 64");
    const past = elf64([{ align: PAGE_16K }]);
    past.writeUInt16LE(9, 56);
    expect(() => loadSegments(past)).toThrow("program headers past the end");
  });
});

describe("assessPackage", () => {
  const name = "lib/arm64-v8a/libnolimesh.so";
  // The first entry's bytes start at 30 + name length + padding: pad them onto a 16 KB boundary.
  const aligned = PAGE_16K - 30 - name.length;

  it("passes 16 KB segments stored on a 16 KB boundary", () => {
    const apk = NodePath.join(scratch, "app.apk");
    writeZip(apk, { [name]: elf64([{ align: PAGE_16K }]) }, aligned);
    expect(assessPackage(apk)).toEqual({ libraries: 1, problems: [] });
  });

  it("fails a 4 KB segment, and a stored library off the boundary in an APK only", () => {
    const apk = NodePath.join(scratch, "app.apk");
    writeZip(apk, { [name]: elf64([{ align: 0x1000 }]) }, aligned);
    expect(assessPackage(apk).problems).toEqual([
      `${name}: LOAD segment aligned to 0x1000, below 0x4000`,
    ]);
    writeZip(apk, { [name]: elf64([{ align: PAGE_16K }]) });
    expect(assessPackage(apk).problems).toEqual([
      `${name}: stored at offset 0x${(30 + name.length).toString(16)}, not on a 16 KB boundary`,
    ]);
    const bundle = NodePath.join(scratch, "app.aab");
    writeZip(bundle, { [`base/${name}`]: elf64([{ align: PAGE_16K }]) });
    expect(assessPackage(bundle).problems).toEqual([]);
    // A deflated library is extracted at install, so where it starts doesn't matter.
    writeZip(apk, { [name]: elf64([{ align: PAGE_16K }]) }, 0, true);
    expect(assessPackage(apk).problems).toEqual([]);
  });

  it("checks every module of a bundle, not only base", () => {
    const bundle = NodePath.join(scratch, "app.aab");
    writeZip(bundle, {
      [`base/${name}`]: elf64([{ align: PAGE_16K }]),
      "feature/lib/arm64-v8a/libfoo.so": elf64([{ align: 0x1000 }]),
    });
    expect(assessPackage(bundle)).toEqual({
      libraries: 2,
      problems: ["feature/lib/arm64-v8a/libfoo.so: LOAD segment aligned to 0x1000, below 0x4000"],
    });
  });

  it("fails a segment whose offset and address sit at different places in a 16 KB page", () => {
    const apk = NodePath.join(scratch, "app.apk");
    writeZip(apk, { [name]: elf64([{ align: PAGE_16K, offset: 0x1000, vaddr: 0x4000 }]) }, aligned);
    expect(assessPackage(apk).problems).toEqual([
      `${name}: LOAD segment at offset 0x1000 maps to 0x4000, not on the same 16 KB page offset`,
    ]);
  });

  it("fails a package with no native libraries", () => {
    const apk = NodePath.join(scratch, "app.apk");
    writeZip(apk, { "classes.dex": Buffer.from("dex") });
    expect(assessPackage(apk).problems).toEqual(["no native libraries"]);
  });
});
