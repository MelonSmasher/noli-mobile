import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Packages published by the noli release to npmjs. They are consumed only as
 * exact versions; scripts/check-contracts-provenance.ts additionally verifies
 * their tarballs against the release.
 */
export const NOLI_SHARED_PACKAGES = [
  "@melonsmasher/noli-contracts",
  "@melonsmasher/noli-presentation",
] as const;

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
// Stable releases only: no ranges, tags, prereleases (RC/canary/nightly) or build metadata.
const EXACT_STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

export interface BunLock {
  readonly workspaces: Readonly<Record<string, PackageJson>>;
  readonly packages: Readonly<Record<string, readonly unknown[]>>;
}

/** bun.lock is JSON with trailing commas. */
export function parseBunLock(text: string): BunLock {
  const parsed: unknown = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("workspaces" in parsed) ||
    !("packages" in parsed)
  ) {
    throw new Error("bun.lock has no workspaces/packages sections.");
  }
  return parsed as BunLock;
}

/**
 * Returns one message per violation; empty means the manifest follows the
 * exact-pin policy and the lockfile resolves exactly those pins.
 */
export function checkDependencyPins(pkg: PackageJson, lock: BunLock): string[] {
  const problems: string[] = [];
  const lockRoot = lock.workspaces[""];
  if (!lockRoot) return ["bun.lock has no root workspace; run bun install."];

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      const label = `${field}.${name}`;
      if (!EXACT_STABLE.test(spec)) {
        const shared = (NOLI_SHARED_PACKAGES as readonly string[]).includes(name)
          ? " Noli shared packages are consumed only as exact published versions."
          : "";
        problems.push(`${label} is "${spec}"; pin an exact stable version such as 1.2.3.${shared}`);
        continue;
      }
      const locked = lockRoot[field]?.[name];
      if (locked !== spec) {
        problems.push(
          `${label} is ${spec} but bun.lock records ${String(locked)}; run bun install.`,
        );
        continue;
      }
      const resolved = lock.packages[name]?.[0];
      if (resolved !== `${name}@${spec}`) {
        problems.push(`${label} pins ${spec} but bun.lock resolves ${String(resolved)}.`);
      }
    }
  }
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(lockRoot[field] ?? {})) {
      if (pkg[field]?.[name] === undefined) {
        problems.push(
          `bun.lock lists ${field}.${name}, which package.json does not; run bun install.`,
        );
      }
    }
  }
  return problems;
}

export function main(root: string): number {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as PackageJson;
  const lock = parseBunLock(readFileSync(path.join(root, "bun.lock"), "utf8"));
  const problems = checkDependencyPins(pkg, lock);
  for (const problem of problems) console.error(`pin: ${problem}`);
  if (problems.length === 0)
    console.log("Dependency pins: every dependency is an exact, locked version.");
  return problems.length === 0 ? 0 : 1;
}
