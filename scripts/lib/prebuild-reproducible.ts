import { createHash } from "node:crypto";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";

import { PROJECT_ROOT, run, type Env } from "./process";

export type Platform = "ios" | "android";

/**
 * Hashes a directory tree: every relative path, its type, and file contents or
 * symlink target, in a fixed order. Two trees hash equal only when they have
 * the same paths and bytes.
 */
export function hashTree(root: string): { hash: string; files: Map<string, string> } {
  const files = new Map<string, string>();
  const visit = (relative: string) => {
    const entries = readdirSync(path.join(root, relative), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const child = path.posix.join(relative, entry.name);
      const absolute = path.join(root, child);
      if (entry.isSymbolicLink()) {
        files.set(child, `link:${readlinkSync(absolute)}`);
      } else if (entry.isDirectory()) {
        files.set(`${child}/`, "dir");
        visit(child);
      } else {
        files.set(child, createHash("sha256").update(readFileSync(absolute)).digest("hex"));
      }
    }
  };
  visit("");
  const tree = createHash("sha256");
  for (const [file, digest] of files) tree.update(`${file}\0${digest}\n`);
  return { hash: tree.digest("hex"), files };
}

/** Paths whose digest differs or that exist in only one tree. */
export function diffTrees(a: Map<string, string>, b: Map<string, string>): string[] {
  const paths = new Set([...a.keys(), ...b.keys()]);
  return [...paths].filter((file) => a.get(file) !== b.get(file)).sort();
}

type Prebuild = (platform: Platform) => void;

const expoPrebuild =
  (env: Env): Prebuild =>
  (platform) => {
    const result = run(
      "bunx",
      ["expo", "prebuild", "--clean", "--no-install", "--platform", platform],
      { cwd: PROJECT_ROOT, env: { ...env, CI: "1", EXPO_NO_GIT_STATUS: "1" }, inherit: true },
    );
    if (result.status !== 0)
      throw new Error(`expo prebuild --platform ${platform} failed (${result.status}).`);
  };

/** Runs two clean prebuilds and compares the generated trees. Returns the exit code. */
export function main(
  args: readonly string[],
  prebuild: Prebuild = expoPrebuild(process.env),
  root: string = PROJECT_ROOT,
): number {
  const platform = args[0];
  if (platform !== "ios" && platform !== "android") {
    console.error("usage: bun scripts/check-prebuild-reproducible.ts ios|android");
    return 1;
  }
  const dir = path.join(root, platform);
  prebuild(platform);
  const first = hashTree(dir);
  prebuild(platform);
  const second = hashTree(dir);
  if (first.hash !== second.hash) {
    console.error(`Two clean ${platform} prebuilds differ:`);
    for (const file of diffTrees(first.files, second.files)) console.error(`  ${file}`);
    return 1;
  }
  console.log(
    `${platform} prebuild is reproducible: ${first.files.size} entries, tree sha256 ${first.hash}`,
  );
  return 0;
}
