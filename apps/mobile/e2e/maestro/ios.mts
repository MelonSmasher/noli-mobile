// oxlint-disable effecttsgo/node-builtin-import -- A device script, run by hand at promotion on a Mac.
/**
 * The Maestro flows' English and German passes on an iOS Simulator (README.md). A fresh launch
 * clears the simulator's whole keychain, so the runner makes its own and deletes it after, unless
 * given one with --udid and --erase-keychain. Share and large text are checked by hand on iOS.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { MAESTRO_VERSION, PASSES, type Pass } from "./passes.mts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    app: { type: "string" },
    // A booted simulator to use instead of a new one: its keychain is erased.
    udid: { type: "string" },
    "erase-keychain": { type: "boolean", default: false },
    // The development app, or the store app with --production.
    "app-id": { type: "string" },
    maestro: { type: "string", default: "maestro" },
    out: { type: "string" },
    // The store variants have no component catalog: their flows tagged `development` are skipped.
    production: { type: "boolean", default: false },
  },
});
if (
  options.app === undefined ||
  !NodeFS.existsSync(options.app) ||
  (options.udid !== undefined && !options["erase-keychain"])
) {
  console.error(
    "usage: node apps/mobile/e2e/maestro/ios.mts --app <Noli.app> [--udid <booted simulator> --erase-keychain] [--app-id codes.noli.mobile.dev] [--maestro <path>] [--out <dir>] [--production]\n" +
      "Without --udid the runner makes a simulator of its own and deletes it after. With one, every\n" +
      "fresh launch erases that simulator's whole keychain: --erase-keychain says that's fine.",
  );
  process.exit(2);
}
const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const APP_ID =
  options["app-id"] ?? (options.production ? "codes.noli.mobile" : "codes.noli.mobile.dev");
const OUT =
  options.out ?? `/tmp/noli-maestro-ios-${new Date().toISOString().replace(/[:.]/g, "-")}`;

// Maestro reports usage to its makers unless told not to: the gate keeps the app's outbound
// discipline.
const MAESTRO_ENV = {
  ...process.env,
  MAESTRO_CLI_NO_ANALYTICS: "1",
  MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: "true",
};
// A pass that hangs ends here rather than never.
const RUN_TIMEOUT_MS = 20 * 60_000;
const run = (command: string, args: readonly string[], allowFailure = false) => {
  const result = NodeChildProcess.spawnSync(command, args, {
    stdio: "inherit",
    timeout: RUN_TIMEOUT_MS,
    env: MAESTRO_ENV,
  });
  // A run past its time is killed with SIGTERM too: report it as the timeout it is, a failure.
  if (result.error) console.error(`${command}: ${result.error.message}`);
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  // Ctrl-C reaches the child, not this process while it waits: stop here, not at the next pass.
  if (!timedOut && (result.signal === "SIGINT" || result.signal === "SIGTERM")) {
    throw new Error(`interrupted (${result.signal})`);
  }
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.status === 0;
};

const output = (command: string, args: readonly string[]) =>
  NodeChildProcess.execFileSync(command, args, {
    encoding: "utf8",
    env: MAESTRO_ENV,
    timeout: 120_000,
  }).trim();
const version = output(options.maestro, ["--version"]);
if (version !== MAESTRO_VERSION) {
  console.warn(`warning: Maestro ${version}; the flows are written for ${MAESTRO_VERSION}.`);
}

// 6.3-inch iPhones, the size the flows were written on, newest first.
const PREFERRED_IPHONES = [".iPhone-18-Pro", ".iPhone-17-Pro", ".iPhone-16-Pro"];

/** A new iPhone simulator on the newest iOS runtime, not yet booted. */
function createSimulator(): string {
  const { runtimes } = JSON.parse(output("xcrun", ["simctl", "list", "-j", "runtimes"])) as {
    runtimes: Array<{
      identifier: string;
      platform: string;
      version: string;
      isAvailable: boolean;
      supportedDeviceTypes?: Array<{ identifier: string; productFamily: string }>;
    }>;
  };
  const runtime = runtimes
    .filter((candidate) => candidate.platform === "iOS" && candidate.isAvailable)
    .sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }))
    .at(-1);
  // A named model where the runtime has one, so the screen stays the same size across Xcodes;
  // otherwise the newest iPhone it lists.
  const iPhones =
    runtime?.supportedDeviceTypes?.filter((type) => type.productFamily === "iPhone") ?? [];
  const deviceType =
    PREFERRED_IPHONES.map((name) => iPhones.find((type) => type.identifier.endsWith(name))).find(
      Boolean,
    ) ?? iPhones.at(-1);
  if (!runtime || !deviceType) throw new Error("No iOS runtime with an iPhone to simulate.");
  console.log(`simulator: ${deviceType.identifier} on ${runtime.identifier}`);
  const udid = output("xcrun", [
    "simctl",
    "create",
    `noli-maestro-${process.pid}`,
    deviceType.identifier,
    runtime.identifier,
  ]);
  return udid;
}

function maestro(UDID: string, pass: Pass): boolean {
  const dir = NodePath.join(OUT, pass.name);
  NodeFS.mkdirSync(dir, { recursive: true });
  return run(
    options.maestro,
    [
      "--device",
      UDID,
      "test",
      NodePath.join(HERE, "flows"),
      "-e",
      `APP_ID=${APP_ID}`,
      "-e",
      `NOLI_LANG=${pass.language}`,
      ...(pass.tags ? ["--include-tags", pass.tags] : []),
      ...(options.production ? ["--exclude-tags", "development"] : []),
      "--format",
      "junit",
      "--output",
      NodePath.join(dir, "report.xml"),
      "--test-output-dir",
      dir,
    ],
    true,
  );
}

NodeFS.mkdirSync(OUT, { recursive: true });
const own = options.udid === undefined;
const UDID = options.udid ?? createSimulator();
const results: Array<{ readonly name: string; readonly passed: boolean }> = [];
let interrupted = false;
try {
  // Booted inside the cleanup, so a simulator that fails to boot is deleted too.
  if (own) {
    run("xcrun", ["simctl", "boot", UDID]);
    output("xcrun", ["simctl", "bootstatus", UDID, "-b"]);
  }
  run("xcrun", ["simctl", "uninstall", UDID, APP_ID], true);
  run("xcrun", ["simctl", "install", UDID, options.app]);
  for (const pass of PASSES.filter((candidate) => candidate.fontScale === 1)) {
    results.push({ name: pass.name, passed: maestro(UDID, pass) });
  }
} catch (error) {
  // Interrupted (Ctrl-C): the summary below still prints what ran.
  console.error(error instanceof Error ? error.message : error);
  interrupted = true;
} finally {
  if (own) {
    run("xcrun", ["simctl", "shutdown", UDID], true);
    if (!run("xcrun", ["simctl", "delete", UDID], true)) {
      console.error(`FAILED to delete the simulator ${UDID}: remove it with xcrun simctl delete.`);
    }
  }
}
for (const result of results) console.log(`${result.passed ? "passed" : "FAILED"}: ${result.name}`);
console.log(`reports and artifacts: ${OUT}`);
process.exit(
  interrupted ? 130 : results.length > 0 && results.every((result) => result.passed) ? 0 : 1,
);
