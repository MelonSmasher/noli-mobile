/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// .github/scripts/verify-release-signer.sh on an App Bundle, with jarsigner
// and keytool replaced by fakes that print what the real tools report.
const SCRIPT = path.resolve(__dirname, "..", ".github", "scripts", "verify-release-signer.sh");
const EXPECTED = "137dcb3d4ce6e85cafffcb166f73b73125089d6e4b71d7e3e5422ddc9d33a72c";
const OTHER = "0".repeat(64);

// A production bundle's report: the verdict first, then a warning line per
// entry, several times what a pipe buffer holds.
const LONG_TAIL = Array.from(
  { length: 3000 },
  (_, i) =>
    `- Entry base/lib/arm64-v8a/lib${i}.so is signed in JarFile but is not signed in JarInputStream`,
).join("\n");

let root: string;
let bin: string;

function executable(file: string, body: string) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

function fingerprint(hex: string) {
  return hex.toUpperCase().match(/../g)!.join(":");
}

function verify(report: string, signer: string) {
  writeFileSync(path.join(root, "report"), `${report}\n`);
  executable(path.join(bin, "jarsigner"), `cat '${path.join(root, "report")}'`);
  executable(
    path.join(bin, "keytool"),
    `echo "Signer #1:"; echo "	 SHA256: ${fingerprint(signer)}"`,
  );
  return spawnSync("bash", [SCRIPT, "app.aab"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    maxBuffer: 16 * 1024 * 1024,
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "verify-release-signer-"));
  bin = path.join(root, "bin");
  mkdirSync(bin);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("verify-release-signer.sh on an App Bundle", () => {
  it("accepts the release key's bundle when jarsigner's report is long", () => {
    const result = verify(`jar verified.\n\nWarning:\n${LONG_TAIL}`, EXPECTED);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`app.aab: signed by the project release key (${EXPECTED})`);
    expect(result.status).toBe(0);
  });

  it("refuses a long report that lists unsigned entries", () => {
    const result = verify(
      `jar verified.\n\nWarning:\nThis jar contains unsigned entries which have not been integrity-checked.\n${LONG_TAIL}`,
      EXPECTED,
    );
    expect(result.stderr).toContain("app.aab is not signed by the project release key alone");
    expect(result.status).toBe(1);
  });

  it("refuses a report without the verdict", () => {
    const result = verify(`jar is unsigned.\n${LONG_TAIL}`, EXPECTED);
    expect(result.stderr).toContain("found: none");
    expect(result.status).toBe(1);
  });

  it("refuses a bundle signed by another key", () => {
    const result = verify(`jar verified.\n${LONG_TAIL}`, OTHER);
    expect(result.stderr).toContain(`found: ${OTHER}`);
    expect(result.status).toBe(1);
  });
});
