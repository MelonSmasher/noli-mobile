/** @jest-environment node */
import { spawnSync } from "node:child_process";
import path from "node:path";

// .github/scripts/release-notes.sh on tag messages as the GitHub API
// returns them: the message, then the signature Git appended to it.
const SCRIPT = path.resolve(__dirname, "..", ".github", "scripts", "release-notes.sh");

const PGP =
  "-----BEGIN PGP SIGNATURE-----\n\niQIzBAABCgAdFiEE\n=abcd\n-----END PGP SIGNATURE-----\n";
const SSH = "-----BEGIN SSH SIGNATURE-----\nU1NIU0lHAAAAAQ\n-----END SSH SIGNATURE-----\n";
const X509 = "-----BEGIN SIGNED MESSAGE-----\nMIAGCSqGSIb3\n-----END SIGNED MESSAGE-----\n";

function notes(message: string) {
  return spawnSync("bash", [SCRIPT], { input: message, encoding: "utf8" });
}

describe("release-notes.sh", () => {
  it.each([
    ["PGP", PGP],
    ["SSH", SSH],
    ["X.509", X509],
  ])("keeps the notes and drops a %s signature", (_, signature) => {
    const result = notes(`Noli Mobile 0.1.1\n\nFirst line.\n- A change.\n${signature}`);
    expect(result.stdout).toBe("First line.\n- A change.\n");
    expect(result.status).toBe(0);
  });

  it("keeps the first note when no blank line follows the title", () => {
    const result = notes(`Noli Mobile 0.1.1\nOnly note.\n${PGP}`);
    expect(result.stdout).toBe("Only note.\n");
    expect(result.status).toBe(0);
  });

  it("keeps blank lines between notes", () => {
    const result = notes("Noli Mobile 0.1.1\n\n\nFirst.\n\nSecond.\n");
    expect(result.stdout).toBe("First.\n\nSecond.\n");
    expect(result.status).toBe(0);
  });

  it.each([
    ["only a title", `Noli Mobile 0.1.1\n${PGP}`],
    ["a title and blank lines", `Noli Mobile 0.1.1\n\n  \n${SSH}`],
  ])("refuses a message with %s", (_, message) => {
    const result = notes(message);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("no notes after its title");
    expect(result.status).toBe(1);
  });
});
