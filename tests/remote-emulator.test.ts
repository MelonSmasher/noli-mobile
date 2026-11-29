/** @jest-environment node */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// scripts/remote-emulator.sh against a fake ssh that runs the remote script on
// this machine, so the real pgrep sees the `bash -lc` shell that carries it.
const SCRIPT = path.resolve(__dirname, "..", "scripts", "remote-emulator.sh");
const AVD = `noli-test-${process.pid}`;

let root: string;
let bin: string;
let sdk: string;
let emulatorStarted: string;
let qemu: ChildProcess | undefined;

function executable(file: string, body: string) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "remote-emulator-"));
  bin = path.join(root, "bin");
  sdk = path.join(root, "sdk");
  emulatorStarted = path.join(root, "emulator-started");
  mkdirSync(bin);
  mkdirSync(path.join(sdk, "emulator"), { recursive: true });
  mkdirSync(path.join(sdk, "platform-tools"));
  const kvm = path.join(root, "kvm");
  writeFileSync(kvm, "");
  // ssh <options...> <host> <command>: run the command here with bash, the
  // login shell on the KVM host (the script's `printf %q` quoting needs it).
  // /dev/kvm is swapped for a writable file so `start` gets past its check.
  executable(
    path.join(bin, "ssh"),
    `for last; do :; done\nexec bash -c "$(printf '%s' "$last" | sed 's#/dev/kvm#${kvm}#')"`,
  );
  // Local adb (status lists devices) and the host SDK's adb (boot wait).
  executable(path.join(bin, "adb"), 'echo "List of devices attached"');
  executable(
    path.join(sdk, "platform-tools", "adb"),
    // Like the real one, wait-for-device returns once the emulator has come up.
    `case "$*" in *wait-for-device*) while [ ! -s '${emulatorStarted}' ]; do sleep 0.1; done;; *getprop*) echo 1;; esac`,
  );
  executable(path.join(sdk, "emulator", "emulator"), `echo "$@" > '${emulatorStarted}'`);
});

afterEach(() => {
  qemu?.kill("SIGKILL");
  qemu = undefined;
  rmSync(root, { recursive: true, force: true });
});

function run(command: "start" | "status") {
  const result = spawnSync("bash", [SCRIPT, command], {
    encoding: "utf8",
    // `start` waits for boot in a loop; a broken fake must fail, not hang.
    timeout: 20_000,
    env: {
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: root,
      NODE_ENV: "test",
      NOLI_EMULATOR_HOST: "kvm-host",
      NOLI_EMULATOR_AVD: AVD,
      NOLI_EMULATOR_SDK: sdk,
    },
  });
  return { status: result.status, stdout: result.stdout };
}

/** A process whose command line looks like the emulator's qemu for AVD. */
async function startFakeQemu() {
  const file = path.join(root, "qemu-system-x86_64-headless");
  executable(file, "sleep 60");
  qemu = spawn("/bin/sh", [file, "-avd", AVD], { stdio: "ignore" });
  await once(qemu, "spawn");
}

describe("remote-emulator.sh", () => {
  it("starts the emulator when none runs, although the remote shell carries the search pattern", () => {
    const { status, stdout } = run("start");
    expect(status).toBe(0);
    expect(stdout).not.toContain("already running");
    expect(stdout).toContain("booted");
    expect(existsSync(emulatorStarted)).toBe(true);
  });

  it("does not start a second emulator", async () => {
    await startFakeQemu();
    const { status, stdout } = run("start");
    expect(status).toBe(0);
    expect(stdout).toContain("already running");
    expect(existsSync(emulatorStarted)).toBe(false);
  });

  it("reports status from the emulator process only", async () => {
    expect(run("status").stdout).toContain("not running");

    await startFakeQemu();
    const { stdout } = run("status");
    expect(stdout).toContain(`qemu-system-x86_64-headless -avd ${AVD}`);
    expect(stdout).not.toContain("not running");
    expect(stdout).not.toContain("bash -lc");
  });
});
