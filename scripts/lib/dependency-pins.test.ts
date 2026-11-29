/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import { type BunLock, checkDependencyPins, parseBunLock } from "./dependency-pins";

const CONTRACTS = "@melonsmasher/noli-contracts";

function fixture(spec: string, resolved = "0.1.0") {
  const pkg = { dependencies: { [CONTRACTS]: spec, react: "19.3.0" } };
  const lock: BunLock = {
    workspaces: { "": { dependencies: { [CONTRACTS]: spec, react: "19.3.0" } } },
    packages: {
      [CONTRACTS]: [`${CONTRACTS}@${resolved}`, "", {}, "sha512-x"],
      react: ["react@19.3.0", "", {}, "sha512-y"],
    },
  };
  return { pkg, lock };
}

describe("checkDependencyPins", () => {
  it("accepts exact pins that the lockfile resolves", () => {
    const { pkg, lock } = fixture("0.1.0");
    expect(checkDependencyPins(pkg, lock)).toEqual([]);
  });

  it("rejects a range on the contracts package even when the resolved package is unchanged", () => {
    // Negative control: same lock resolution (0.1.0), only the spec widened.
    for (const spec of ["^0.1.0", "~0.1.0", ">=0.1.0", "0.1.x", "*", "latest"]) {
      const { pkg, lock } = fixture(spec);
      const problems = checkDependencyPins(pkg, lock);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`dependencies.${CONTRACTS} is "${spec}"`);
    }
  });

  it("rejects prereleases, sibling checkouts and git sources", () => {
    for (const spec of [
      "0.1.0-rc.1",
      "file:../noli/packages/contracts",
      "link:@melonsmasher/noli-contracts",
      "workspace:*",
      "git+https://github.com/MelonSmasher/noli.git",
      "github:MelonSmasher/noli",
    ]) {
      const { pkg, lock } = fixture(spec);
      expect(checkDependencyPins(pkg, lock)).toHaveLength(1);
    }
  });

  it("rejects a pin the lockfile resolves to another version", () => {
    const { pkg, lock } = fixture("0.1.0", "0.1.1");
    expect(checkDependencyPins(pkg, lock)).toEqual([
      `dependencies.${CONTRACTS} pins 0.1.0 but bun.lock resolves ${CONTRACTS}@0.1.1.`,
    ]);
  });

  it("rejects a lockfile that is out of date with package.json", () => {
    const { pkg, lock } = fixture("0.1.0");
    const stale: BunLock = {
      ...lock,
      workspaces: { "": { dependencies: { react: "19.3.0", "left-pad": "1.3.0" } } },
    };
    expect(checkDependencyPins(pkg, stale)).toEqual([
      `dependencies.${CONTRACTS} is 0.1.0 but bun.lock records undefined; run bun install.`,
      "bun.lock lists dependencies.left-pad, which package.json does not; run bun install.",
    ]);
  });

  it("passes on this repository's package.json and bun.lock", () => {
    const root = path.resolve(__dirname, "..", "..");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const lock = parseBunLock(readFileSync(path.join(root, "bun.lock"), "utf8"));
    expect(checkDependencyPins(pkg, lock)).toEqual([]);
  });
});
