/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// .github/scripts/pepk-export.py against a fake `java` that prompts like
// pepk's java.io.Console (echo off, then the prompt) and records what it read.
const SCRIPT = path.resolve(__dirname, "..", ".github", "scripts", "pepk-export.py");
const STORE_PASSWORD = "store-secret-1";
const KEY_PASSWORD = "key-secret-2";
// A real RSA public key's DER body (SubjectPublicKeyInfo), as Play's PEM carries.
const PEM_BODY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAv63JZqxUQRcq3LcYc6FGkEG4vZpHZfumvjv+9eY786PwyDJAcb+V7vOtD9D8UewX3hg0gR4QtiZYRM8dT2/ovU3NMGADTJH8DNTzN5j6MjI33dvc3xcq4kP7pguqgXfMI7EgnfDTzOWffZEJ+jjSPjc/g2I8w+Kexsp5H8gniFZokuHOAjAj1fX5PQqgsER7Xh4Oob3NLR08hleYIHVqhdVtoe03zOPridqiOwwVorgB/d+Rnayj7SakYXuitULF+LYWl2rs3k0aHFsL0aQOTMgr44T3LuGPTjRwF4x5WOzhpn6J+gxBUCi9aPuOzcZy4YqIXGGMRsC/C9Mpr6dULQIDAQAB";
const HEX_KEY = "ab".repeat(68);

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pepk-export-"));
  // Prompts on the terminal with echo off, like Console.readPassword, then
  // writes its arguments, the answers and the encryption key file to files.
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
    --encryption-key-path=*) cp "\${arg#*=}" "${root}/key.pem" ;;
    --output=*) [ "\${FAKE_PEPK_NO_OUTPUT:-}" = 1 ] || echo zip > "\${arg#*=}" ;;
  esac
done
exit "\${FAKE_PEPK_STATUS:-0}"
`,
  );
  chmodSync(path.join(root, "java"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(key: string, env: Record<string, string> = {}) {
  return spawnSync(
    "python3",
    [SCRIPT, "pepk.jar", "release.keystore", "noli", path.join(root, "out.zip")],
    {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH ?? ""}`,
        NOLI_ANDROID_KEYSTORE_PASSWORD: STORE_PASSWORD,
        NOLI_ANDROID_KEY_PASSWORD: KEY_PASSWORD,
        PLAY_ENCRYPTION_PUBLIC_KEY: key,
        ...env,
      },
    },
  );
}

const args = () => readFileSync(path.join(root, "args"), "utf8").trim().split("\n");

describe(".github/scripts/pepk-export.py", () => {
  it("answers both password prompts on the terminal without echoing them", () => {
    const result = run(`-----BEGIN PUBLIC KEY-----\n${PEM_BODY}\n-----END PUBLIC KEY-----\n`);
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

  it("rewraps a PEM key a one-line input flattened and uses RSA AES key wrap", () => {
    const result = run(`-----BEGIN PUBLIC KEY----- ${PEM_BODY} -----END PUBLIC KEY-----`);
    expect(result.status).toBe(0);
    expect(args()).toEqual([
      "-jar",
      "pepk.jar",
      "--keystore=release.keystore",
      "--alias=noli",
      `--output=${path.join(root, "out.zip")}`,
      "--include-cert",
      "--rsa-aes-encryption",
      expect.stringMatching(/^--encryption-key-path=.*encryption_public_key\.pem$/),
    ]);
    const pem = readFileSync(path.join(root, "key.pem"), "utf8");
    expect(pem.split("\n")[0]).toBe("-----BEGIN PUBLIC KEY-----");
    expect(pem.replace(/-----[A-Z ]+-----|\s/g, "")).toBe(PEM_BODY);
    expect(pem.split("\n").every((line) => line.length <= 64)).toBe(true);
  });

  it("passes the older hex key as --encryptionkey", () => {
    expect(run(HEX_KEY).status).toBe(0);
    expect(args().slice(5)).toEqual(["--include-cert", `--encryptionkey=${HEX_KEY}`]);
  });

  it("refuses a key that is neither PEM nor hex before running pepk", () => {
    const result = run("not a key");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("neither a PEM public key nor a 136-digit hex key");
    expect(existsSync(path.join(root, "args"))).toBe(false);
  });

  it("refuses to run without both passwords", () => {
    const result = run(HEX_KEY, { NOLI_ANDROID_KEY_PASSWORD: "" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("NOLI_ANDROID_KEY_PASSWORD is not set");
  });

  it("fails with pepk's status, and when pepk writes no output", () => {
    expect(run(HEX_KEY, { FAKE_PEPK_STATUS: "3" }).status).toBe(3);
    rmSync(path.join(root, "out.zip"), { force: true });
    const result = run(HEX_KEY, { FAKE_PEPK_NO_OUTPUT: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrote no");
  });
});
