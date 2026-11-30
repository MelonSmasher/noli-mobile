/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// .github/scripts/pepk-export.py against a fake `java` that prompts like
// pepk's java.io.Console (echo off, then the prompt) and records what it read.
const SCRIPT = path.resolve(__dirname, "..", ".github", "scripts", "pepk-export.py");
// The workflow encrypts to this committed key only; the dispatcher can't pick another.
const PLAY_KEY = path.resolve(__dirname, "..", ".github", "play-encryption-public-key.pem");
const STORE_PASSWORD = "store-secret-1";
const KEY_PASSWORD = "key-secret-2";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pepk-export-"));
  // Prompts on the terminal with echo off, like Console.readPassword, then
  // writes its arguments and the answers to files.
  writeFileSync(
    path.join(root, "java"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$@" > "${root}/args"
read -rsp "Enter password for store 'release.keystore':" store; echo
read -rsp "Enter password for key 'noli':" key; echo
printf '%s\\n%s\\n' "$store" "$key" > "${root}/answers"
for arg in "$@"; do
  case "$arg" in
    --output=*) [ "\${FAKE_PEPK_NO_OUTPUT:-}" = 1 ] || echo zip > "\${arg#*=}" ;;
  esac
done
exit "\${FAKE_PEPK_STATUS:-0}"
`,
  );
  chmodSync(path.join(root, "java"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(env: Record<string, string> = {}, key = PLAY_KEY) {
  return spawnSync(
    "python3",
    [SCRIPT, "pepk.jar", "release.keystore", "noli", key, path.join(root, "out.zip")],
    {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH ?? ""}`,
        NOLI_ANDROID_KEYSTORE_PASSWORD: STORE_PASSWORD,
        NOLI_ANDROID_KEY_PASSWORD: KEY_PASSWORD,
        ...env,
      },
    },
  );
}

const args = () => readFileSync(path.join(root, "args"), "utf8").trim().split("\n");

describe(".github/scripts/pepk-export.py", () => {
  it("answers both password prompts on the terminal without echoing them", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(readFileSync(path.join(root, "answers"), "utf8")).toBe(
      `${STORE_PASSWORD}\n${KEY_PASSWORD}\n`,
    );
    const output = result.stdout + result.stderr;
    expect(output).toContain("Enter password for key 'noli':");
    expect(output).not.toContain(STORE_PASSWORD);
    expect(output).not.toContain(KEY_PASSWORD);
    expect(args().join(" ")).not.toContain("secret");
  });

  it("encrypts to the given key with RSA AES key wrap", () => {
    expect(run().status).toBe(0);
    expect(args()).toEqual([
      "-jar",
      "pepk.jar",
      "--keystore=release.keystore",
      "--alias=noli",
      `--output=${path.join(root, "out.zip")}`,
      "--include-cert",
      "--rsa-aes-encryption",
      `--encryption-key-path=${PLAY_KEY}`,
    ]);
  });

  it("refuses a missing key file before running pepk", () => {
    const result = run({}, path.join(root, "missing.pem"));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("no encryption key at");
    expect(existsSync(path.join(root, "args"))).toBe(false);
  });

  it("refuses to run without both passwords", () => {
    const result = run({ NOLI_ANDROID_KEY_PASSWORD: "" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NOLI_ANDROID_KEY_PASSWORD is not set");
  });

  it("fails with pepk's status, and when pepk writes no output", () => {
    expect(run({ FAKE_PEPK_STATUS: "3" }).status).toBe(3);
    rmSync(path.join(root, "out.zip"), { force: true });
    const result = run({ FAKE_PEPK_NO_OUTPUT: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrote no");
  });
});
