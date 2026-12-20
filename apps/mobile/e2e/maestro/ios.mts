// oxlint-disable effecttsgo/node-builtin-import -- A device script, run by hand at promotion on a Mac.
/**
 * The Maestro flows on an iOS Simulator that is already booted (README.md): a fresh install of the
 * .app, then the English and German passes. The large-text pass and the share draft are Android's:
 * Maestro can't set iOS's text size or share into the app.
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
    udid: { type: "string" },
    // The development app, or the store app with --production.
    "app-id": { type: "string" },
    maestro: { type: "string", default: "maestro" },
    out: { type: "string" },
    // The store variants have no component catalog: their flows tagged `development` are skipped.
    production: { type: "boolean", default: false },
  },
});
if (options.app === undefined || !NodeFS.existsSync(options.app) || options.udid === undefined) {
  console.error(
    "usage: node apps/mobile/e2e/maestro/ios.mts --app <Noli.app> --udid <booted simulator> [--app-id codes.noli.mobile.dev] [--maestro <path>] [--out <dir>] [--production]",
  );
  process.exit(2);
}
const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const UDID = options.udid;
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
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.status === 0;
};

const version = NodeChildProcess.execFileSync(options.maestro, ["--version"], {
  encoding: "utf8",
  env: MAESTRO_ENV,
}).trim();
if (version !== MAESTRO_VERSION) {
  console.warn(`warning: Maestro ${version}; the flows are written for ${MAESTRO_VERSION}.`);
}

function maestro(pass: Pass): boolean {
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
run("xcrun", ["simctl", "uninstall", UDID, APP_ID], true);
run("xcrun", ["simctl", "install", UDID, options.app]);

const results = PASSES.filter((pass) => pass.fontScale === 1).map((pass) => ({
  name: pass.name,
  passed: maestro(pass),
}));
for (const result of results) console.log(`${result.passed ? "passed" : "FAILED"}: ${result.name}`);
console.log(`reports and artifacts: ${OUT}`);
process.exit(results.every((result) => result.passed) ? 0 : 1);
