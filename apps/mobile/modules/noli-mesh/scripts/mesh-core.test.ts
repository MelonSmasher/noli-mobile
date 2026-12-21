import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  APP_MINIMUM,
  CONSUMER,
  LOCK_FILE,
  MOBILE_C_ABI,
  consumerArgs,
  fetchPackage,
  main,
  readLock,
  resolveSource,
} from "./mesh-core.mts";

let scratch: string;
beforeEach(() => {
  scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mesh-core-test-"));
});
afterEach(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

describe("the committed lock", () => {
  it("pins one tagged GitHub release with both platforms", () => {
    const lock = JSON.parse(NodeFS.readFileSync(LOCK_FILE, "utf8"));
    expect(lock.tag).toBe(`v${lock.version}`);
    expect(lock.registry).toBe(
      `https://github.com/MelonSmasher/noli-mesh-core/releases/download/v${lock.version}`,
    );
    expect(lock.source_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.mobile_c_abi).toBe(2);
    expect(MOBILE_C_ABI).toBe(2);
    expect(lock.platforms.ios.targets).toEqual(["ios-arm64", "ios-arm64-simulator"]);
    expect(lock.platforms.android.targets).toEqual(["android-arm64-v8a", "android-x86_64"]);
  });
});

describe("a lock for another mobile C ABI", () => {
  it("is refused before anything is fetched", () => {
    const lockFile = NodePath.join(scratch, "lock.json");
    const lock = JSON.parse(NodeFS.readFileSync(LOCK_FILE, "utf8"));
    NodeFS.writeFileSync(lockFile, JSON.stringify({ ...lock, mobile_c_abi: 1 }));
    expect(() => readLock(lockFile)).toThrow(/mobile_c_abi 1; this module needs 2/);
    const python = NodePath.join(scratch, "never.sh");
    NodeFS.writeFileSync(python, "#!/bin/sh\nexit 0\n");
    NodeFS.chmodSync(python, 0o755);
    const dest = NodePath.join(scratch, "vendor", "ios");
    expect(() =>
      fetchPackage({
        platform: "ios",
        source: { kind: "registry" },
        cache: NodePath.join(scratch, "cache"),
        dest,
        lockFile,
        python,
      }),
    ).toThrow(/this module needs 2/);
    expect(NodeFS.existsSync(dest)).toBe(false);
  });
});

describe("the command line", () => {
  it("refuses --from or --cache without a directory", () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (message: string) => void errors.push(message);
    try {
      expect(main(["fetch", "ios", "--from"])).toBe(2);
      expect(main(["fetch", "ios", "--cache"])).toBe(2);
      expect(main(["fetch", "--from", "--offline", "ios"])).toBe(2);
      expect(main(["fetch", "--cache", "", "ios"])).toBe(2);
    } finally {
      console.error = original;
    }
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(/^--from needs a directory/);
    expect(errors[1]).toMatch(/^--cache needs a directory/);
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
    const mirror = NodePath.join(scratch, "mirror");
    const dest = NodePath.join(scratch, "vendor", "ios");
    NodeFS.mkdirSync(mirror);
    // The pinned sizes with the wrong bytes.
    NodeFS.writeFileSync(
      NodePath.join(mirror, lock.platforms.ios.manifest.filename),
      Buffer.alloc(lock.platforms.ios.manifest.size, 0x20),
    );
    NodeFS.writeFileSync(
      NodePath.join(mirror, lock.platforms.ios.archive.filename),
      Buffer.alloc(lock.platforms.ios.archive.size),
    );
    expect(() =>
      fetchPackage({
        platform: "ios",
        source: { kind: "mirror", dir: mirror },
        cache: NodePath.join(scratch, "cache"),
        dest,
      }),
    ).toThrow(/mobile_consumer/);
    expect(NodeFS.existsSync(dest)).toBe(false);
  });

  it("lets the consumer download the pinned release itself", () => {
    const python = NodePath.join(scratch, "argv.sh");
    NodeFS.writeFileSync(python, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    NodeFS.chmodSync(python, 0o755);
    const report = fetchPackage({
      platform: "ios",
      source: { kind: "registry" },
      cache: NodePath.join(scratch, "cache"),
      dest: NodePath.join(scratch, "vendor", "ios"),
      python,
    });
    const lines = report.split("\n");
    expect(lines.slice(0, 2)).toEqual([CONSUMER, "fetch"]);
    expect(lines).not.toContain("--from");
    expect(lines).not.toContain("--offline");
  });
});
