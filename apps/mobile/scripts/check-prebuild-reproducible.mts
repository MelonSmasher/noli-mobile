/**
 * Two clean prebuilds of a platform must write the same native project, byte for byte, so the
 * project a release builds follows from the commit alone. A promotion gate (section 10.5 of
 * PORT-PLAN.md), run from apps/mobile: node scripts/check-prebuild-reproducible.mts ios|android
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export type Platform = "ios" | "android";

/** Every path under `root` with its type, and its file's SHA-256 or its link's target. */
export function hashTree(root: string): { hash: string; files: Map<string, string> } {
  const files = new Map<string, string>();
  const visit = (relative: string) => {
    const entries = NodeFS.readdirSync(NodePath.join(root, relative), {
      withFileTypes: true,
    }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const child = NodePath.posix.join(relative, entry.name);
      const absolute = NodePath.join(root, child);
      if (entry.isSymbolicLink()) {
        files.set(child, `link:${NodeFS.readlinkSync(absolute)}`);
      } else if (entry.isDirectory()) {
        files.set(`${child}/`, "dir");
        visit(child);
      } else {
        files.set(
          child,
          NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(absolute)).digest("hex"),
        );
      }
    }
  };
  visit("");
  const tree = NodeCrypto.createHash("sha256");
  for (const [file, digest] of files) tree.update(`${file}\0${digest}\n`);
  return { hash: tree.digest("hex"), files };
}

/** Paths whose digest differs, or that exist in only one tree. */
export function diffTrees(a: Map<string, string>, b: Map<string, string>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((file) => a.get(file) !== b.get(file));
}

const APP_ROOT = NodePath.resolve(import.meta.dirname, "..");

function expoPrebuild(platform: Platform): void {
  const result = NodeChildProcess.spawnSync(
    NodePath.join(APP_ROOT, "node_modules/.bin/expo"),
    ["prebuild", "--clean", "--no-install", "--platform", platform],
    { cwd: APP_ROOT, env: { ...process.env, CI: "1", EXPO_NO_GIT_STATUS: "1" }, stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`expo prebuild --platform ${platform} failed (${String(result.status)}).`);
  }
}

/** Runs two clean prebuilds and compares the trees they write. Answers the exit code. */
export function main(
  args: ReadonlyArray<string>,
  prebuild: (platform: Platform) => void = expoPrebuild,
  root: string = APP_ROOT,
): number {
  const platform = args[0];
  if (args.length !== 1 || (platform !== "ios" && platform !== "android")) {
    console.error("usage: node scripts/check-prebuild-reproducible.mts ios|android");
    return 2;
  }
  const directory = NodePath.join(root, platform);
  prebuild(platform);
  const first = hashTree(directory);
  prebuild(platform);
  const second = hashTree(directory);
  if (first.hash !== second.hash) {
    console.error(`Two clean ${platform} prebuilds differ:`);
    for (const file of diffTrees(first.files, second.files).sort()) console.error(`  ${file}`);
    return 1;
  }
  console.log(
    `${platform} prebuild is reproducible: ${first.files.size} entries, tree sha256 ${first.hash}`,
  );
  return 0;
}

// Run as a script (paths compared through symlinks, such as macOS's /tmp).
if (
  process.argv[1] !== undefined &&
  NodeFS.realpathSync(process.argv[1]) ===
    NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
) {
  process.exitCode = main(process.argv.slice(2));
}
