/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// scripts/emulator-ready.sh against a fake adb whose answers change with the
// number of polls so far.
const SCRIPT = path.resolve(__dirname, "..", "scripts", "emulator-ready.sh");

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "emulator-ready-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * A fake adb: `get-state` prints `device` from poll `deviceAt` on (else
 * fails like adb with no device), `getprop sys.boot_completed` prints 1 from
 * poll `bootedAt` on, and `pm path android` answers from poll `pmAt` on.
 * A poll is one `get-state` call; Infinity means never.
 */
function run({
  deviceAt = Infinity,
  bootedAt = Infinity,
  pmAt = Infinity,
  timeout = 15,
  getStateDelay = 0,
  pmDelay = 0,
}: {
  deviceAt?: number;
  bootedAt?: number;
  pmAt?: number;
  timeout?: number;
  /** Seconds `get-state` takes before answering (a wedged transport). */
  getStateDelay?: number;
  /** Seconds `pm path android` takes before answering. */
  pmDelay?: number;
}) {
  const polls = path.join(root, "polls");
  writeFileSync(polls, "0");
  const n = (value: number) => (Number.isFinite(value) ? String(value) : "999999");
  const adb = path.join(root, "adb");
  writeFileSync(
    adb,
    `#!/bin/sh
p=$(cat '${polls}')
case "$*" in
  *get-state*) p=$((p + 1)); echo "$p" > '${polls}'; sleep ${getStateDelay}
    [ "$p" -ge ${n(deviceAt)} ] && { echo device; exit 0; }
    echo "error: device 'emulator-5554' not found" >&2; exit 1;;
  *sys.boot_completed*) [ "$p" -ge ${n(bootedAt)} ] && printf '1\\r\\n'; exit 0;;
  *"pm path android"*) sleep ${pmDelay}; [ "$p" -ge ${n(pmAt)} ] && { echo package:/system/framework/framework-res.apk; exit 0; }
    echo "cmd: Can't find service: package"; exit 20;;
esac
exit 1
`,
  );
  chmodSync(adb, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    EMULATOR_READY_TIMEOUT: String(timeout),
    EMULATOR_READY_INTERVAL_MS: "50",
  };
  delete env.ANDROID_HOME;
  const started = Date.now();
  const result = spawnSync("bash", [SCRIPT, "emulator-5554"], {
    encoding: "utf8",
    env,
    timeout: 20_000,
  });
  return {
    ...result,
    polls: Number(readFileSync(polls, "utf8")),
    elapsedMs: Date.now() - started,
  };
}

describe("scripts/emulator-ready.sh", () => {
  it("succeeds once the device is listed, booted and its package manager answers", () => {
    const result = run({ deviceAt: 2, bootedAt: 4, pmAt: 6 });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^emulator-5554 booted after \d+s\.$/m);
    expect(result.polls).toBe(6);
  });

  it("fails within its timeout when the emulator never appears", () => {
    const result = run({ timeout: 2 });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      "emulator-5554 did not boot within 2s (adb state: none, sys.boot_completed: unset).\n",
    );
  });

  it("fails when the emulator is listed but never finishes booting", () => {
    const result = run({ deviceAt: 1, timeout: 2 });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/adb state: device, sys\.boot_completed: unset\)\.$/m);
  });

  it("does not accept sys.boot_completed alone while the package manager is down", () => {
    const result = run({ deviceAt: 1, bootedAt: 1, timeout: 2 });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/adb state: device, sys\.boot_completed: 1\)\.$/m);
  });

  // The whole wait is bounded by EMULATOR_READY_TIMEOUT.
  it("gives up at its timeout while adb get-state hangs", () => {
    const result = run({ timeout: 2, getStateDelay: 30 });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      "emulator-5554 did not boot within 2s (adb state: none, sys.boot_completed: unset).\n",
    );
    expect(result.elapsedMs).toBeGreaterThanOrEqual(2000);
    // Well under the 20 s a single adb call may take: the deadline cut it short.
    expect(result.elapsedMs).toBeLessThan(4500);
  });

  it("does not accept a package manager answer that arrives after the timeout", () => {
    const result = run({ deviceAt: 1, bootedAt: 1, pmAt: 1, pmDelay: 3, timeout: 2 });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.elapsedMs).toBeLessThan(4500);
  });
});
