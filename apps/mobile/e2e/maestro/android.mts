// oxlint-disable effecttsgo/node-builtin-import -- A device script, run at promotion (ci.yml) or by hand.
/**
 * The Maestro flows on an Android device that is already running (README.md): a fresh install of
 * the APK, then the English pass, the German pass, and the large-text pass, each with the share
 * draft where it applies. Writes a JUnit report and Maestro's artifacts per pass to --out.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { MAESTRO_VERSION, PASSES, type Pass } from "./passes.mts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    apk: { type: "string" },
    serial: { type: "string" },
    // The development app, or the store app with --production.
    "app-id": { type: "string" },
    maestro: { type: "string", default: "maestro" },
    out: { type: "string" },
    // The store variants have no component catalog: their flows tagged `development` are skipped.
    production: { type: "boolean", default: false },
    // The run uninstalls the app first, erasing its data: only on an emulator, unless this is set
    // for a disposable device.
    "allow-device": { type: "boolean", default: false },
  },
});
if (options.apk === undefined || !NodeFS.existsSync(options.apk) || options.serial === undefined) {
  console.error(
    "usage: node apps/mobile/e2e/maestro/android.mts --apk <release apk> --serial <adb serial> [--app-id codes.noli.mobile.dev] [--maestro <path>] [--out <dir>] [--production] [--allow-device]",
  );
  process.exit(2);
}
const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const SERIAL = options.serial;
const APP_ID =
  options["app-id"] ?? (options.production ? "codes.noli.mobile" : "codes.noli.mobile.dev");
const OUT =
  options.out ?? `/tmp/noli-maestro-android-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const SDK =
  process.env.ANDROID_HOME ??
  process.env.ANDROID_SDK_ROOT ??
  NodePath.join(process.env.HOME ?? "", "Android/Sdk");
const ADB = NodePath.join(SDK, "platform-tools/adb");

// Maestro reports usage to its makers unless told not to: the gate keeps the app's outbound
// discipline.
const MAESTRO_ENV = {
  ...process.env,
  MAESTRO_CLI_NO_ANALYTICS: "1",
  MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: "true",
};
// Set when Ctrl-C (or a kill) ends a child: the run stops instead of starting the next pass.
let interruptedBy: string | null = null;
// A pass that hangs (a device gone, a dialog in the way) ends here rather than at CI's timeout.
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
    interruptedBy = result.signal;
    throw new Error(`interrupted (${result.signal})`);
  }
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.status === 0;
};
const adb = (...args: string[]) => run(ADB, ["-s", SERIAL, ...args]);
const adbOutput = (...args: string[]) =>
  NodeChildProcess.execFileSync(ADB, ["-s", SERIAL, ...args], {
    encoding: "utf8",
    timeout: 120_000,
  }).trim();

const version = NodeChildProcess.execFileSync(options.maestro, ["--version"], {
  encoding: "utf8",
  env: MAESTRO_ENV,
  timeout: 120_000,
}).trim();
if (version !== MAESTRO_VERSION) {
  console.warn(`warning: Maestro ${version}; the flows are written for ${MAESTRO_VERSION}.`);
}

/** One `maestro test` over `paths`, its report and artifacts under OUT/<name>. */
function maestro(name: string, paths: readonly string[], pass: Pass, tags?: string): boolean {
  const dir = NodePath.join(OUT, name);
  NodeFS.mkdirSync(dir, { recursive: true });
  return run(
    options.maestro,
    [
      "--device",
      SERIAL,
      "test",
      ...paths,
      "-e",
      `APP_ID=${APP_ID}`,
      "-e",
      `NOLI_LANG=${pass.language}`,
      ...(tags ? ["--include-tags", tags] : []),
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

/** The share draft: a fresh install in the pass's language, text shared in, the draft checked. */
function shareDraft(pass: Pass): boolean {
  if (!maestro(`${pass.name}-share-prepare`, [NodePath.join(HERE, "share/prepare.yaml")], pass)) {
    return false;
  }
  adb(
    "shell",
    `am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'Check the flaky test' -p '${APP_ID}'`,
  );
  return maestro(`${pass.name}-share`, [NodePath.join(HERE, "share/share-draft.yaml")], pass);
}

NodeFS.mkdirSync(OUT, { recursive: true });
adb("wait-for-device");
// An emulator says so in one of these, depending on its Android version and image.
const emulator =
  adbOutput("shell", "getprop", "ro.kernel.qemu") === "1" ||
  adbOutput("shell", "getprop", "ro.boot.qemu") === "1" ||
  ["ranchu", "goldfish"].includes(adbOutput("shell", "getprop", "ro.hardware"));
if (!emulator && !options["allow-device"]) {
  console.error(
    `${SERIAL} isn't an emulator. The run uninstalls ${APP_ID} first, erasing its data: pass --allow-device only for a disposable device.`,
  );
  process.exit(2);
}
// A fresh install: one from another key can't be updated in place.
run(ADB, ["-s", SERIAL, "uninstall", APP_ID], true);
adb("install", options.apk);

// The text size is put back however the run ends: unset again if it was unset. Ctrl-C stops a
// run through its child (run() stops at a signalled child); the restore is retried once if a
// second Ctrl-C cuts it short.
const fontScale = adbOutput("shell", "settings", "get", "system", "font_scale");
const restoreOnce = () =>
  run(
    ADB,
    !fontScale || fontScale === "null"
      ? ["-s", SERIAL, "shell", "settings", "delete", "system", "font_scale"]
      : ["-s", SERIAL, "shell", "settings", "put", "system", "font_scale", fontScale],
    true,
  );
const restoreFontScale = () => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return restoreOnce();
    } catch {
      // Interrupted: try again.
    }
  }
  return false;
};
const results: Array<{ readonly name: string; readonly passed: boolean }> = [];
try {
  for (const pass of PASSES) {
    try {
      adb("shell", "settings", "put", "system", "font_scale", String(pass.fontScale));
      results.push({
        name: pass.name,
        passed: maestro(pass.name, [NodePath.join(HERE, "flows")], pass, pass.tags),
      });
      if (pass.share) results.push({ name: `${pass.name} share`, passed: shareDraft(pass) });
    } catch (error) {
      if (interruptedBy !== null) break;
      console.error(error);
      results.push({ name: `${pass.name} (adb failed)`, passed: false });
    }
  }
} finally {
  if (!restoreFontScale()) {
    console.error(`FAILED to restore ${SERIAL}'s text size (font_scale ${fontScale}).`);
    results.push({ name: "text size restored", passed: false });
  }
}

for (const result of results) console.log(`${result.passed ? "passed" : "FAILED"}: ${result.name}`);
console.log(`reports and artifacts: ${OUT}`);
if (interruptedBy !== null) {
  console.error(`interrupted (${interruptedBy}): the passes after it didn't run.`);
  process.exit(interruptedBy === "SIGTERM" ? 143 : 130);
}
process.exit(results.every((result) => result.passed) ? 0 : 1);
