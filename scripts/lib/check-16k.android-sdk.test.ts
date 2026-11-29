/** @jest-environment node */
// Builds fixture APKs from freshly compiled NDK libraries; needs ANDROID_HOME
// (NDK + build-tools) and `zip`. Run: bunx jest -c jest.android-sdk.config.js
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { main, ndkToolchainBin, resolveTools, type Tools } from "./check-16k";
import { runChecked } from "./process";

jest.setTimeout(120_000);

let work: string;
let tools: Tools;
const libs: Record<"arm64Aligned" | "arm64Misaligned" | "x86_64Aligned" | "notElf", string> = {
  arm64Aligned: "",
  arm64Misaligned: "",
  x86_64Aligned: "",
  notElf: "",
};

function compile(target: string, maxPageSize: number, name: string): string {
  const source = path.join(work, "noli.c");
  const output = path.join(work, name);
  runChecked(path.join(ndkToolchainBin(), `${target}24-clang`), [
    "-shared",
    `-Wl,-z,max-page-size=${maxPageSize}`,
    "-o",
    output,
    source,
  ]);
  return output;
}

interface FixtureOptions {
  /** zip compression level: 0 stores entries, 9 deflates them. */
  readonly level: 0 | 9;
  /** `page`: zipalign -P 16 -f 4; `four`: zipalign -f 4 (4-byte, not page aligned). */
  readonly align: "page" | "four";
}

/** Packs `entries` (zip entry name -> file) into an APK-shaped zip and aligns it. */
function fixtureApk(
  name: string,
  entries: Readonly<Record<string, string>>,
  options: FixtureOptions,
): string {
  const staging = path.join(work, `${name}-staging`);
  mkdirSync(staging);
  writeFileSync(path.join(staging, "AndroidManifest.xml"), "<manifest/>\n");
  for (const [entry, file] of Object.entries(entries)) {
    mkdirSync(path.join(staging, path.dirname(entry)), { recursive: true });
    copyFileSync(file, path.join(staging, entry));
  }
  const unaligned = path.join(work, `${name}-unaligned.zip`);
  runChecked("zip", ["-q", "-X", `-${options.level}`, unaligned, "AndroidManifest.xml"], {
    cwd: staging,
  });
  runChecked("zip", ["-q", "-X", `-${options.level}`, unaligned, ...Object.keys(entries)], {
    cwd: staging,
  });
  const apk = path.join(work, `${name}.apk`);
  const pageArgs = options.align === "page" ? ["-P", "16"] : [];
  runChecked(tools.zipalign, [...pageArgs, "-f", "4", unaligned, apk]);
  return apk;
}

function check(...apks: string[]): { code: number; out: string; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(apks, {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const stored = { level: 0, align: "page" } as const;

beforeAll(() => {
  tools = resolveTools();
  work = mkdtempSync(path.join(os.tmpdir(), "check-16k-sdk-"));
  writeFileSync(path.join(work, "noli.c"), "int noli_add(int a, int b) { return a + b; }\n");
  libs.arm64Aligned = compile("aarch64-linux-android", 16384, "arm64-16k.so");
  libs.arm64Misaligned = compile("aarch64-linux-android", 4096, "arm64-4k.so");
  libs.x86_64Aligned = compile("x86_64-linux-android", 16384, "x86_64-16k.so");
  libs.notElf = path.join(work, "not-elf.so");
  writeFileSync(libs.notElf, "this is not an ELF file\n");
});

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

it("passes a page-aligned APK whose libraries all have 16 KiB LOAD segments", () => {
  const apk = fixtureApk(
    "aligned",
    {
      "lib/arm64-v8a/libnoli.so": libs.arm64Aligned,
      "lib/x86_64/libnoli.so": libs.x86_64Aligned,
    },
    stored,
  );
  const result = check(apk);
  expect(result.err).toBe("");
  expect(result.out).toMatch(/arm64-v8a\s+libnoli\.so\s+0x4000\s+ok/);
  expect(result.out).toMatch(/x86_64\s+libnoli\.so\s+0x4000\s+ok/);
  expect(result.out).toContain("zipalign -c -P 16 -v 4: ok");
  expect(result.out).toContain("Summary: 1 APK(s), 2 libraries, 0 APK(s) failed");
  expect(result.code).toBe(0);
});

it("fails a library linked with 4 KiB max-page-size (negative control)", () => {
  const apk = fixtureApk(
    "misaligned-elf",
    {
      "lib/arm64-v8a/libgood.so": libs.arm64Aligned,
      "lib/arm64-v8a/libbad.so": libs.arm64Misaligned,
    },
    stored,
  );
  // The zip itself is page aligned, so only the ELF check can fail it.
  runChecked(tools.zipalign, ["-c", "-P", "16", "-v", "4", apk]);
  const result = check(apk);
  expect(result.out).toMatch(/arm64-v8a\s+libbad\.so\s+0x1000\s+FAIL/);
  expect(result.out).toMatch(/arm64-v8a\s+libgood\.so\s+0x4000\s+ok/);
  expect(result.out).toContain("FAIL lib/arm64-v8a/libbad.so: LOAD align 0x1000 < 0x4000");
  expect(result.code).toBe(1);
});

it("fails a stored library that is not 16 KiB page-aligned in the zip", () => {
  const apk = fixtureApk(
    "not-page-aligned",
    { "lib/arm64-v8a/libnoli.so": libs.arm64Aligned },
    { level: 0, align: "four" },
  );
  // 4-byte alignment holds; only the 16 KiB page alignment of the .so is missing.
  runChecked(tools.zipalign, ["-c", "-v", "4", apk]);
  const result = check(apk);
  expect(result.out).toMatch(/arm64-v8a\s+libnoli\.so\s+0x4000\s+ok/);
  expect(result.out).toContain("zipalign -c -P 16 -v 4: FAIL");
  expect(result.out).toMatch(
    /FAIL zipalign -c -P 16 -v 4 failed: \d+ lib\/arm64-v8a\/libnoli\.so \(BAD/,
  );
  expect(result.code).toBe(1);
});

it("checks compressed libraries by ELF alignment; zipalign accepts compressed entries", () => {
  const good = fixtureApk(
    "compressed-aligned",
    { "lib/arm64-v8a/libnoli.so": libs.arm64Aligned },
    { level: 9, align: "page" },
  );
  const goodResult = check(good);
  expect(goodResult.out).toMatch(/arm64-v8a\s+libnoli\.so\s+0x4000\s+ok/);
  expect(goodResult.code).toBe(0);

  const bad = fixtureApk(
    "compressed-misaligned",
    { "lib/arm64-v8a/libnoli.so": libs.arm64Misaligned },
    { level: 9, align: "page" },
  );
  const badResult = check(bad);
  expect(badResult.out).toContain("zipalign -c -P 16 -v 4: ok");
  expect(badResult.out).toContain("FAIL lib/arm64-v8a/libnoli.so: LOAD align 0x1000 < 0x4000");
  expect(badResult.code).toBe(1);
});

it("fails an APK without lib/<abi>/*.so, ignoring .so files elsewhere", () => {
  const apk = fixtureApk(
    "no-so",
    {
      "assets/libdecoy.so": libs.arm64Misaligned,
      "lib/arm64-v8a/nested/libdeep.so": libs.arm64Misaligned,
    },
    stored,
  );
  const result = check(apk);
  expect(result.out).toContain("FAIL no lib/<abi>/*.so entries found");
  expect(result.out).not.toContain("libdecoy.so");
  expect(result.out).not.toContain("libdeep.so");
  expect(result.code).toBe(1);
});

it("fails a .so that is not an ELF file", () => {
  const apk = fixtureApk("not-elf", { "lib/arm64-v8a/libtext.so": libs.notElf }, stored);
  const result = check(apk);
  expect(result.out).toMatch(/arm64-v8a\s+libtext\.so\s+-\s+FAIL/);
  expect(result.out).toContain("FAIL lib/arm64-v8a/libtext.so: llvm-readelf failed:");
  expect(result.code).toBe(1);
});

it("checks every APK argument and fails when any one fails", () => {
  const good = fixtureApk("multi-good", { "lib/arm64-v8a/libnoli.so": libs.arm64Aligned }, stored);
  const bad = fixtureApk("multi-bad", { "lib/arm64-v8a/libnoli.so": libs.arm64Misaligned }, stored);
  const result = check(good, bad);
  expect(result.out).toContain(`Summary: 2 APK(s), 2 libraries, 1 APK(s) failed: ${bad}`);
  expect(result.code).toBe(1);
});

it("fails when an APK argument does not exist", () => {
  const result = check(path.join(work, "missing.apk"));
  expect(result.err).toContain("check-16k: APK not found:");
  expect(result.code).toBe(1);
});
