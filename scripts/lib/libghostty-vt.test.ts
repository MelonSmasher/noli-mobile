import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  compareOutputs,
  hashTree,
  hostKey,
  lockedFiles,
  normalizeArchiveHeaders,
  parseLock,
  readLock,
  sha256,
  xcframeworkPlist,
} from "./libghostty-vt";
import { PROJECT_ROOT } from "./process";

const HASH = "a".repeat(64);

function lock(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    ghostty: { repository: "https://github.com/ghostty-org/ghostty.git", commit: "0".repeat(40) },
    zig: {
      version: "0.16.0",
      tarballs: { "aarch64-macos": { url: "https://ziglang.org/download/x.tar.xz", sha256: HASH } },
    },
    flags: ["-Demit-lib-vt"],
    patches: { "0001.patch": HASH },
    android: { ndk: "27.1.12297006", targets: { "arm64-v8a": "aarch64-linux-android" } },
    outputs: { apple: { "apple/a": HASH }, android: { "android/b": HASH } },
    ...overrides,
  });
}

test("the committed lock pins every input exactly", () => {
  const committed = readLock();
  expect(committed.ghostty.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(committed.zig.version).toBe("0.16.0");
  expect(Object.keys(committed.outputs.apple).length).toBeGreaterThan(0);
  expect(Object.keys(committed.outputs.android).length).toBeGreaterThan(0);
});

test("a lock with a floating or unverifiable pin is refused", () => {
  expect(() => parseLock(lock())).not.toThrow();
  expect(() => parseLock(lock({ ghostty: { repository: "https://x", commit: "main" } }))).toThrow(
    /commit/,
  );
  expect(() => parseLock(lock({ zig: { version: "master", tarballs: {} } }))).toThrow(
    /zig.version/,
  );
  expect(() =>
    parseLock(
      lock({
        zig: {
          version: "0.16.0",
          tarballs: { host: { url: "https://example.com/zig.tar.xz", sha256: HASH } },
        },
      }),
    ),
  ).toThrow(/ziglang.org/);
  expect(() => parseLock(lock({ patches: { "0001.patch": "short" } }))).toThrow(/SHA-256/);
  expect(() => parseLock(lock({ android: { ndk: "latest", targets: {} } }))).toThrow(/ndk/);
});

test("hosts map onto Zig's tarball names", () => {
  expect(hostKey("darwin", "arm64")).toBe("aarch64-macos");
  expect(hostKey("linux", "x64")).toBe("x86_64-linux");
});

test("any missing, changed or extra file fails the comparison", () => {
  const expected = { a: HASH, b: HASH };
  expect(compareOutputs(expected, { a: HASH, b: HASH }, "x")).toEqual([]);
  expect(compareOutputs(expected, { a: HASH }, "x")).toEqual(["x: b is missing"]);
  expect(compareOutputs(expected, { a: HASH, b: "b".repeat(64), c: HASH }, "x")).toEqual([
    `x: b has SHA-256 ${"b".repeat(64)}, the lock ${HASH}`,
    "x: c is not in the lock",
  ]);
  expect(compareOutputs({}, {}, "x")).toEqual(["x: the lock records no files"]);
});

test("each platform's files are its libraries plus the shared headers and licence", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vt-tree-"));
  try {
    for (const file of [
      "apple/x.a",
      "android/jniLibs/arm64-v8a/y.so",
      "include/ghostty/vt.h",
      "LICENSE",
    ]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), file);
    }
    const tree = hashTree(root);
    expect(tree["apple/x.a"]).toBe(sha256(Buffer.from("apple/x.a")));
    expect(Object.keys(lockedFiles(tree, "apple")).sort()).toEqual([
      "LICENSE",
      "apple/x.a",
      "include/ghostty/vt.h",
    ]);
    expect(Object.keys(lockedFiles(tree, "android")).sort()).toEqual([
      "LICENSE",
      "android/jniLibs/arm64-v8a/y.so",
      "include/ghostty/vt.h",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the xcframework lists exactly the device and simulator slices", () => {
  const plist = xcframeworkPlist();
  expect(plist.match(/<string>ios-arm64<\/string>/g)).toHaveLength(1);
  expect(plist.match(/<string>ios-arm64-simulator<\/string>/g)).toHaveLength(1);
  expect(plist).toContain("<string>simulator</string>");
  expect(plist).not.toContain("macos");
  expect(xcframeworkPlist()).toBe(plist);
});

/** A BSD ar archive whose members carry the given uid, gid and octal mode. */
function archive(members: readonly { name: string; body: string; uid: string; mode: string }[]) {
  const field = (value: string, width: number) => value.padEnd(width, " ");
  const parts = members.map(({ name, body, uid, mode }) => {
    const data = body.length % 2 ? `${body}\n` : body;
    const header =
      field(name, 16) +
      field("0", 12) +
      field(uid, 6) +
      field(uid, 6) +
      field(mode, 8) +
      field(String(body.length), 10) +
      "`\n";
    return header + data;
  });
  return Buffer.from(`!<arch>\n${parts.join("")}`, "latin1");
}

test("archive member modes and owners no longer depend on how the objects were written", () => {
  const umask077 = archive([
    { name: "compiler_rt.o", body: "rt", uid: "501", mode: "100600" },
    { name: "zcu.o", body: "odd", uid: "501", mode: "100600" },
  ]);
  const umask022 = archive([
    { name: "compiler_rt.o", body: "rt", uid: "0", mode: "100644" },
    { name: "zcu.o", body: "odd", uid: "0", mode: "100644" },
  ]);
  // Control: the raw archives differ only in those header fields.
  expect(umask077.equals(umask022)).toBe(false);
  expect(umask077.length).toBe(umask022.length);
  expect(normalizeArchiveHeaders(umask077).equals(normalizeArchiveHeaders(umask022))).toBe(true);
  expect(normalizeArchiveHeaders(umask022).equals(umask022)).toBe(true);
});

test("a truncated or foreign archive is refused rather than rewritten", () => {
  const whole = archive([{ name: "a.o", body: "abcd", uid: "0", mode: "100644" }]);
  expect(() => normalizeArchiveHeaders(whole.subarray(0, whole.length - 2))).toThrow(
    /ends inside a member/,
  );
  expect(() => normalizeArchiveHeaders(Buffer.from("not an archive"))).toThrow(/not an ar/);
});

test("the shipped licence bundle carries every notice the terminal module needs", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(PROJECT_ROOT, "third-party-licenses.json"), "utf8"),
  ) as {
    entries: { name: string; textId: string }[];
    texts: Record<string, string>;
  };
  const textOf = (name: string) =>
    manifest.texts[manifest.entries.find((entry) => entry.name === name)!.textId]!;
  expect(textOf("ghostty (libghostty-vt)")).toContain("Mitchell Hashimoto");
  expect(textOf("T3 Code (terminal module patches)")).toContain("Copyright (c) 2026 T3 Tools Inc.");
  expect(textOf("T3 Code (terminal module patches)")).toContain("Permission is hereby granted");
  for (const name of ["wuffs", "uucode", "zig (compiler_rt, std)"])
    expect(textOf(name).length).toBeGreaterThan(500);
});
