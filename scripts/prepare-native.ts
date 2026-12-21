// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A build-time step run before prebuild.
/**
 * Fetches Mesh Core before a native build: once `apps/mobile/modules/noli-mesh` is in the tree it
 * is autolinked, and CocoaPods and Gradle fail without its artifacts. Run it before
 * `expo prebuild` and `pod install`. Until the module lands it has nothing to do.
 *
 *   node scripts/prepare-native.ts [ios] [android]   (both when none is named)
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const MESH_CORE = NodePath.join(ROOT, "apps/mobile/modules/noli-mesh/scripts/mesh-core.mts");

const platforms = process.argv.slice(2);
for (const platform of platforms) {
  if (platform !== "ios" && platform !== "android") {
    console.error(`Unknown platform "${platform}": name ios, android or both.`);
    process.exit(2);
  }
}

if (!NodeFS.existsSync(MESH_CORE)) {
  console.log("No noli-mesh module in this tree: Mesh Core is not needed.");
} else {
  NodeChildProcess.execFileSync(
    process.execPath,
    [MESH_CORE, "fetch", ...(platforms.length > 0 ? platforms : ["ios", "android"])],
    { cwd: ROOT, stdio: "inherit" },
  );
}
