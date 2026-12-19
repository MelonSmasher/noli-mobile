import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  APP_MINIMUM,
  CONSUMER,
  LOCK_FILE,
  consumerArgs,
  fetchPackage,
  readLock,
  resolveSource,
} from "./mesh-core.mts";

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "mesh-core-test-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe("the committed lock", () => {
  it("pins one tagged GitHub release with both platforms", () => {
    const lock = JSON.parse(readFileSync(LOCK_FILE, "utf8"));
    expect(lock.tag).toBe(`v${lock.version}`);
    expect(lock.registry).toBe(
      `https://github.com/MelonSmasher/noli-mesh-core/releases/download/v${lock.version}`,
    );
    expect(lock.source_commit).toMatch(/^[0-9a-f]{40}$/);
    // 1 until Mesh Core publishes the forwarded dial (mobile_c_abi 2); see MeshCore.swift.
    expect([1, 2]).toContain(lock.mobile_c_abi);
    expect(lock.platforms.ios.targets).toEqual(["ios-arm64", "ios-arm64-simulator"]);
    expect(lock.platforms.android.targets).toEqual(["android-arm64-v8a", "android-x86_64"]);
  });
});

describe("resolveSource", () => {
  it("prefers files on disk, then the cache, then the public release", () => {
    expect(resolveSource("/m", true)).toEqual({ kind: "mirror", dir: "/m" });
    expect(resolveSource(undefined, true)).toEqual({ kind: "cache" });
    expect(resolveSource(undefined, false)).toEqual({ kind: "registry" });
  });
});

describe("consumerArgs", () => {
  it("passes the app's own floors so the consumer refuses a package built for a newer OS", () => {
    expect(APP_MINIMUM.ios).toBe("18.0");
    expect(APP_MINIMUM.android).toBe("26");
    const args = consumerArgs({
      lockFile: "/l.json",
      platform: "android",
      dest: "/d",
      cache: "/c",
      offline: true,
    });
    expect(args.slice(1)).toEqual([
      "fetch",
      "/l.json",
      "android",
      "/d",
      "--cache",
      "/c",
      "--app-minimum",
      "26",
      "--offline",
    ]);
  });
});

describe("fetchPackage", () => {
  it("installs nothing when the files differ from the lock (reference consumer)", async () => {
    const lock = readLock();
    const mirror = path.join(scratch, "mirror");
    const dest = path.join(scratch, "vendor", "ios");
    mkdirSync(mirror);
    // The pinned sizes with the wrong bytes.
    writeFileSync(
      path.join(mirror, lock.platforms.ios.manifest.filename),
      Buffer.alloc(lock.platforms.ios.manifest.size, 0x20),
    );
    writeFileSync(
      path.join(mirror, lock.platforms.ios.archive.filename),
      Buffer.alloc(lock.platforms.ios.archive.size),
    );
    expect(() =>
      fetchPackage({
        platform: "ios",
        source: { kind: "mirror", dir: mirror },
        cache: path.join(scratch, "cache"),
        dest,
      }),
    ).toThrow(/mobile_consumer/);
    expect(existsSync(dest)).toBe(false);
  });

  it("lets the consumer download the pinned release itself", () => {
    const python = path.join(scratch, "argv.sh");
    writeFileSync(python, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    chmodSync(python, 0o755);
    const report = fetchPackage({
      platform: "ios",
      source: { kind: "registry" },
      cache: path.join(scratch, "cache"),
      dest: path.join(scratch, "vendor", "ios"),
      python,
    });
    const lines = report.split("\n");
    expect(lines.slice(0, 2)).toEqual([CONSUMER, "fetch"]);
    expect(lines).not.toContain("--from");
    expect(lines).not.toContain("--offline");
  });
});
