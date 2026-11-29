/** @jest-environment node */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  assessApk,
  assessLibrary,
  compareVersionNames,
  formatReport,
  main,
  ndkHostTag,
  parseLoadAlignments,
  resolveTools,
  ZipFile,
} from "./check-16k";

// Captured from NDK 30.0.16248370 `llvm-readelf -lW` (LLVM 21).

/** aarch64-linux-android24-clang -shared -Wl,-z,max-page-size=16384 */
const ALIGNED = `
Elf file type is DYN (Shared object file)
Entry point 0x0
There are 8 program headers, starting at offset 64

Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x0001c0 0x0001c0 R   0x8
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x000610 0x000610 R E 0x4000
  LOAD           0x000610 0x0000000000004610 0x0000000000004610 0x0001b8 0x0009f0 RW  0x4000
  DYNAMIC        0x000628 0x0000000000004628 0x0000000000004628 0x000170 0x000170 RW  0x8
  GNU_RELRO      0x000610 0x0000000000004610 0x0000000000004610 0x0001b8 0x0009f0 R   0x1
  GNU_EH_FRAME   0x000440 0x0000000000000440 0x0000000000000440 0x000044 0x000044 R   0x4
  GNU_STACK      0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RW  0x0
  NOTE           0x000200 0x0000000000000200 0x0000000000000200 0x000098 0x000098 R   0x4

 Section to Segment mapping:
  Segment Sections...
   00     
   01     .note.android.ident .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rela.dyn .rela.plt .eh_frame_hdr .eh_frame .text .plt 
   02     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   03     .dynamic 
   04     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   05     .eh_frame_hdr 
   06     
   07     .note.android.ident 
   None   .comment .debug_line .symtab .shstrtab .strtab 
`;

/** aarch64-linux-android24-clang -shared -Wl,-z,max-page-size=4096 */
const MISALIGNED = `
Elf file type is DYN (Shared object file)
Entry point 0x0
There are 8 program headers, starting at offset 64

Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x0001c0 0x0001c0 R   0x8
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x000610 0x000610 R E 0x1000
  LOAD           0x000610 0x0000000000001610 0x0000000000001610 0x0001b8 0x0009f0 RW  0x1000
  DYNAMIC        0x000628 0x0000000000001628 0x0000000000001628 0x000170 0x000170 RW  0x8
  GNU_RELRO      0x000610 0x0000000000001610 0x0000000000001610 0x0001b8 0x0009f0 R   0x1
  GNU_EH_FRAME   0x000440 0x0000000000000440 0x0000000000000440 0x000044 0x000044 R   0x4
  GNU_STACK      0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RW  0x0
  NOTE           0x000200 0x0000000000000200 0x0000000000000200 0x000098 0x000098 R   0x4

 Section to Segment mapping:
  Segment Sections...
   00     
   01     .note.android.ident .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rela.dyn .rela.plt .eh_frame_hdr .eh_frame .text .plt 
   02     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   03     .dynamic 
   04     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   05     .eh_frame_hdr 
   06     
   07     .note.android.ident 
   None   .comment .debug_line .symtab .shstrtab .strtab 
`;

/** NDK sysroot/usr/lib/aarch64-linux-android/libc++_shared.so: three LOAD segments. */
const MULTI_LOAD_ALIGNED = `
Elf file type is DYN (Shared object file)
Entry point 0x0
There are 11 program headers, starting at offset 64

Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x000268 0x000268 R   0x8
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x150b70 0x150b70 R E 0x4000
  LOAD           0x150b70 0x0000000000154b70 0x0000000000154b70 0x00a0e8 0x00b490 RW  0x4000
  LOAD           0x15ac58 0x0000000000162c58 0x0000000000162c58 0x000238 0x007df0 RW  0x4000
  DYNAMIC        0x159778 0x000000000015d778 0x000000000015d778 0x0001d0 0x0001d0 RW  0x8
  GNU_RELRO      0x150b70 0x0000000000154b70 0x0000000000154b70 0x00a0e8 0x00b490 R   0x1
  GNU_EH_FRAME   0x07eca4 0x000000000007eca4 0x000000000007eca4 0x004784 0x004784 R   0x4
  GNU_STACK      0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RW  0x0
  GNU_PROPERTY   0x000368 0x0000000000000368 0x0000000000000368 0x000020 0x000020 R   0x8
  NOTE           0x0002a8 0x00000000000002a8 0x00000000000002a8 0x0000bc 0x0000bc R   0x4
  NOTE           0x000368 0x0000000000000368 0x0000000000000368 0x000020 0x000020 R   0x8

 Section to Segment mapping:
  Segment Sections...
   00
   01     .note.android.ident .note.gnu.build-id .note.gnu.property .dynsym .gnu.version .gnu.version_r .gnu.hash .hash .dynstr .rela.dyn .rela.plt .rodata .gcc_except_table .eh_frame_hdr .eh_frame .text __lcxx_override .plt
   02     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt .relro_padding
   03     .data .bss
   04     .dynamic
   05     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt .relro_padding
   06     .eh_frame_hdr
   07
   08     .note.gnu.property
   09     .note.android.ident .note.gnu.build-id
   10     .note.gnu.property
   None   .comment .debug_abbrev .debug_info .debug_ranges .debug_str .debug_line .debug_loc .symtab .shstrtab .strtab
`;

/** NDK sysroot/usr/lib/riscv64-linux-android/libc++_shared.so: four 4 KiB LOAD segments. */
const MULTI_LOAD_MISALIGNED = `
Elf file type is DYN (Shared object file)
Entry point 0x0
There are 12 program headers, starting at offset 64

Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x0002a0 0x0002a0 R   0x8
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x092698 0x092698 R   0x1000
  LOAD           0x092698 0x0000000000093698 0x0000000000093698 0x087dc8 0x087dc8 R E 0x1000
  LOAD           0x11a460 0x000000000011c460 0x000000000011c460 0x00a060 0x00aba0 RW  0x1000
  LOAD           0x1244c0 0x00000000001274c0 0x00000000001274c0 0x0001c0 0x007490 RW  0x1000
  TLS            0x11a460 0x000000000011b460 0x000000000011b460 0x000000 0x000010 R   0x8
  DYNAMIC        0x122fc8 0x0000000000124fc8 0x0000000000124fc8 0x0001d0 0x0001d0 RW  0x8
  GNU_RELRO      0x11a460 0x000000000011c460 0x000000000011c460 0x00a060 0x00aba0 R   0x1
  GNU_EH_FRAME   0x075914 0x0000000000075914 0x0000000000075914 0x0045ac 0x0045ac R   0x4
  GNU_STACK      0x000000 0x0000000000000000 0x0000000000000000 0x000000 0x000000 RW  0x0
  NOTE           0x0002e0 0x00000000000002e0 0x00000000000002e0 0x0000bc 0x0000bc R   0x4
  ATTRIBUTES     0x124887 0x0000000000000000 0x0000000000000000 0x0000d8 0x0000d8 R   0x1

 Section to Segment mapping:
  Segment Sections...
   00
   01     .note.android.ident .note.gnu.build-id .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rela.dyn .relr.dyn .rela.plt .rodata .gcc_except_table .eh_frame_hdr .eh_frame
   02     .text __lcxx_override .plt
   03     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt .relro_padding
   04     .data .bss
   05     .tbss
   06     .dynamic
   07     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt .relro_padding
   08     .eh_frame_hdr
   09
   10     .note.android.ident .note.gnu.build-id
   11     .riscv.attributes
   None   .comment .debug_abbrev .debug_info .debug_ranges .debug_str .debug_line .debug_loc .symtab .shstrtab .strtab
`;

/** armv7a-linux-androideabi24-clang -shared -Wl,-z,max-page-size=4096 (32-bit column widths). */
const ELF32_MISALIGNED = `
Elf file type is DYN (Shared object file)
Entry point 0x0
There are 8 program headers, starting at offset 52

Program Headers:
  Type           Offset   VirtAddr   PhysAddr   FileSiz MemSiz  Flg Align
  PHDR           0x000034 0x00000034 0x00000034 0x00100 0x00100 R   0x4
  LOAD           0x000000 0x00000000 0x00000000 0x003e0 0x003e0 R E 0x1000
  LOAD           0x0003e0 0x000013e0 0x000013e0 0x000dc 0x00c20 RW  0x1000
  DYNAMIC        0x0003ec 0x000013ec 0x000013ec 0x000b8 0x000b8 RW  0x4
  GNU_RELRO      0x0003e0 0x000013e0 0x000013e0 0x000dc 0x00c20 R   0x1
  GNU_STACK      0x000000 0x00000000 0x00000000 0x00000 0x00000 RW  0x0
  NOTE           0x000134 0x00000134 0x00000134 0x00098 0x00098 R   0x4
  EXIDX          0x0002cc 0x000002cc 0x000002cc 0x00018 0x00018 R   0x4

 Section to Segment mapping:
  Segment Sections...
   00     
   01     .note.android.ident .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rel.dyn .ARM.exidx .rel.plt .text .plt 
   02     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   03     .dynamic 
   04     .data.rel.ro .fini_array .dynamic .got.plt .relro_padding 
   05     
   06     .note.android.ident 
   07     .ARM.exidx 
   None   .comment .ARM.attributes .debug_line .symtab .shstrtab .strtab 
`;

/** aarch64-linux-android24-clang -c (relocatable object, no program headers). */
const NO_PROGRAM_HEADERS = `
There are no program headers in this file.

 Section to Segment mapping:
  Segment Sections...
   None   .strtab .text .comment .note.GNU-stack .eh_frame .rela.eh_frame .symtab 
`;

const ZIPALIGN_OK = { ok: true, badEntries: [] };

describe("parseLoadAlignments", () => {
  it("reads every LOAD Align and ignores other program headers", () => {
    expect(parseLoadAlignments(ALIGNED)).toEqual([0x4000, 0x4000]);
    expect(parseLoadAlignments(MISALIGNED)).toEqual([0x1000, 0x1000]);
  });

  it("reads multi-LOAD libraries in file order", () => {
    expect(parseLoadAlignments(MULTI_LOAD_ALIGNED)).toEqual([0x4000, 0x4000, 0x4000]);
    expect(parseLoadAlignments(MULTI_LOAD_MISALIGNED)).toEqual([0x1000, 0x1000, 0x1000, 0x1000]);
  });

  it("reads 32-bit ELF program headers", () => {
    expect(parseLoadAlignments(ELF32_MISALIGNED)).toEqual([0x1000, 0x1000]);
  });

  it("returns no alignments when the file has no program headers", () => {
    expect(parseLoadAlignments(NO_PROGRAM_HEADERS)).toEqual([]);
  });

  it("rejects a LOAD line it cannot read instead of skipping it", () => {
    const truncated = ALIGNED.replace("RW  0x4000", "RW");
    expect(() => parseLoadAlignments(truncated)).toThrow(/Unrecognised LOAD program header/);
  });
});

describe("assessApk", () => {
  const lib = (
    loadAligns: readonly number[] | { error: string },
    entry = "lib/arm64-v8a/a.so",
  ) => ({
    entry,
    loadAligns,
  });

  it("fails an APK without native libraries", () => {
    const result = assessApk("app.apk", [], ZIPALIGN_OK);
    expect(result.failures).toEqual(["no lib/<abi>/*.so entries found"]);
  });

  it("passes when every LOAD segment is aligned to 16 KiB or more", () => {
    const result = assessApk(
      "app.apk",
      [
        lib(parseLoadAlignments(MULTI_LOAD_ALIGNED), "lib/arm64-v8a/libc++_shared.so"),
        lib([0x10000, 0x4000], "lib/x86_64/libbig.so"),
      ],
      ZIPALIGN_OK,
    );
    expect(result.failures).toEqual([]);
    expect(result.libraries).toEqual([
      { abi: "arm64-v8a", library: "libc++_shared.so", minLoadAlign: 0x4000, failure: null },
      { abi: "x86_64", library: "libbig.so", minLoadAlign: 0x4000, failure: null },
    ]);
  });

  it("fails on the smallest LOAD alignment even when others are aligned", () => {
    const result = assessApk("app.apk", [lib([0x4000, 0x3fff, 0x10000])], ZIPALIGN_OK);
    expect(result.libraries[0]?.minLoadAlign).toBe(0x3fff);
    expect(result.failures).toEqual(["lib/arm64-v8a/a.so: LOAD align 0x3fff < 0x4000"]);
  });

  it("fails 4 KiB libraries, reporting each one", () => {
    const result = assessApk(
      "app.apk",
      [
        lib(parseLoadAlignments(ALIGNED), "lib/arm64-v8a/libok.so"),
        lib(parseLoadAlignments(ELF32_MISALIGNED), "lib/armeabi-v7a/libold.so"),
      ],
      ZIPALIGN_OK,
    );
    expect(result.failures).toEqual(["lib/armeabi-v7a/libold.so: LOAD align 0x1000 < 0x4000"]);
  });

  it("fails a library without LOAD segments or one readelf could not read", () => {
    const result = assessApk(
      "app.apk",
      [
        lib(parseLoadAlignments(NO_PROGRAM_HEADERS), "lib/arm64-v8a/libobj.so"),
        lib({ error: "llvm-readelf failed: not ELF" }, "lib/arm64-v8a/libtext.so"),
      ],
      ZIPALIGN_OK,
    );
    expect(result.failures).toEqual([
      "lib/arm64-v8a/libobj.so: no LOAD program headers",
      "lib/arm64-v8a/libtext.so: llvm-readelf failed: not ELF",
    ]);
    expect(result.libraries.map((entry) => entry.minLoadAlign)).toEqual([null, null]);
  });

  it("fails when zipalign fails even though every ELF is aligned", () => {
    const result = assessApk("app.apk", [lib([0x4000])], {
      ok: false,
      badEntries: ["168 lib/arm64-v8a/a.so (BAD - 168)"],
    });
    expect(result.failures).toEqual([
      "zipalign -c -P 16 -v 4 failed: 168 lib/arm64-v8a/a.so (BAD - 168)",
    ]);
  });

  it("refuses entries outside lib/<abi>/*.so", () => {
    expect(() => assessLibrary(lib([0x4000], "lib/arm64-v8a/nested/a.so"))).toThrow(
      /Not a native library entry/,
    );
  });
});

describe("formatReport", () => {
  it("lists ABI, library and minimum LOAD alignment per library and summarises failures", () => {
    const passing = assessApk(
      "good.apk",
      [{ entry: "lib/arm64-v8a/libgood.so", loadAligns: [0x4000] }],
      ZIPALIGN_OK,
    );
    const failing = assessApk(
      "bad.apk",
      [{ entry: "lib/x86_64/libbad.so", loadAligns: [0x1000] }],
      ZIPALIGN_OK,
    );
    const report = formatReport([passing, failing]);
    expect(report).toMatch(/arm64-v8a\s+libgood\.so\s+0x4000\s+ok/);
    expect(report).toMatch(/x86_64\s+libbad\.so\s+0x1000\s+FAIL/);
    expect(report).toContain("FAIL lib/x86_64/libbad.so: LOAD align 0x1000 < 0x4000");
    expect(report).toContain("Summary: 2 APK(s), 2 libraries, 1 APK(s) failed: bad.apk");
  });
});

describe("tool resolution", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "check-16k-test-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function touch(...parts: string[]): string {
    const file = path.join(root, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "");
    return file;
  }

  const readelfIn = (ndk: string) =>
    path.join(ndk, "toolchains", "llvm", "prebuilt", "linux-x86_64", "bin", "llvm-readelf");

  it("orders version directories numerically with releases after pre-releases", () => {
    const names = ["9.0.0", "36.0.0", "36.0.0-rc1", "30.0.16248370", "27.1.12297006", "36.1.0"];
    expect([...names].sort(compareVersionNames)).toEqual([
      "9.0.0",
      "27.1.12297006",
      "30.0.16248370",
      "36.0.0-rc1",
      "36.0.0",
      "36.1.0",
    ]);
  });

  it("uses the newest NDK and build-tools under ANDROID_HOME", () => {
    touch(readelfIn(path.join("sdk", "ndk", "9.1.0")));
    const newest = touch(readelfIn(path.join("sdk", "ndk", "30.0.16248370")));
    touch("sdk", "build-tools", "9.0.0", "zipalign");
    const zipalign = touch("sdk", "build-tools", "36.0.0", "zipalign");
    touch("sdk", "build-tools", "36.0.0-rc1", "zipalign");
    const env = { ANDROID_HOME: path.join(root, "sdk") };
    expect(resolveTools(env, "linux")).toEqual({ readelf: newest, zipalign });
  });

  it("prefers ANDROID_NDK_HOME and ZIPALIGN over ANDROID_HOME", () => {
    touch(readelfIn(path.join("sdk", "ndk", "30.0.16248370")));
    touch("sdk", "build-tools", "36.0.0", "zipalign");
    const readelf = touch(readelfIn("pinned-ndk"));
    const zipalign = touch("bin", "zipalign");
    const env = {
      ANDROID_HOME: path.join(root, "sdk"),
      ANDROID_NDK_HOME: path.join(root, "pinned-ndk"),
      ZIPALIGN: zipalign,
    };
    expect(resolveTools(env, "linux")).toEqual({ readelf, zipalign });
  });

  it("reports a missing llvm-readelf, zipalign or SDK", () => {
    touch("sdk", "ndk", "30.0.16248370", "source.properties");
    touch("sdk", "build-tools", "36.0.0", "zipalign");
    expect(() => resolveTools({ ANDROID_HOME: path.join(root, "sdk") }, "linux")).toThrow(
      /llvm-readelf not found/,
    );

    touch(readelfIn(path.join("sdk", "ndk", "30.0.16248370")));
    expect(() =>
      resolveTools({ ANDROID_HOME: path.join(root, "sdk"), ZIPALIGN: "/nonexistent" }, "linux"),
    ).toThrow(/ZIPALIGN does not exist/);

    rmSync(path.join(root, "sdk", "build-tools"), { recursive: true });
    expect(() => resolveTools({ ANDROID_HOME: path.join(root, "sdk") }, "linux")).toThrow(
      /build-tools not found/,
    );

    expect(() => resolveTools({}, "linux")).toThrow(/Set ANDROID_HOME/);
  });

  it("maps hosts to NDK prebuilt tags", () => {
    expect(ndkHostTag("darwin")).toBe("darwin-x86_64");
    expect(ndkHostTag("linux")).toBe("linux-x86_64");
    expect(() => ndkHostTag("win32")).toThrow(/No Android NDK host tag/);
  });

  it("exits non-zero from main when a tool is missing", () => {
    const stderr: string[] = [];
    const code = main([path.join(root, "app.apk")], {
      env: { ANDROID_HOME: path.join(root, "missing-sdk") },
      platform: "linux",
      stdout: () => undefined,
      stderr: (text) => stderr.push(text),
    });
    expect(code).toBe(1);
    expect(stderr.join("\n")).toMatch(/check-16k: Set ANDROID_HOME/);
  });

  it("exits non-zero from main without arguments", () => {
    const stderr: string[] = [];
    expect(main([], { stderr: (text) => stderr.push(text) })).toBe(1);
    expect(stderr).toEqual(["Usage: bun scripts/check-16k.ts <apk>..."]);
  });

  it("rejects a file that is not a zip archive", () => {
    const file = touch("not.apk");
    writeFileSync(file, "x".repeat(64));
    expect(() => new ZipFile(file)).toThrow(/is not a zip file/);
  });
});
