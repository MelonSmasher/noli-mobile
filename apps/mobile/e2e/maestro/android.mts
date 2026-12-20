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
    "app-id": { type: "string", default: "codes.noli.mobile.dev" },
    maestro: { type: "string", default: "maestro" },
    out: { type: "string" },
    // The store variants have no component catalog: their flows tagged `development` are skipped.
    production: { type: "boolean", default: false },
  },
});
if (options.apk === undefined || !NodeFS.existsSync(options.apk) || options.serial === undefined) {
  console.error(
    "usage: node apps/mobile/e2e/maestro/android.mts --apk <release apk> --serial <adb serial> [--app-id codes.noli.mobile.dev] [--maestro <path>] [--out <dir>] [--production]",
  );
  process.exit(2);
}
const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const SERIAL = options.serial;
const APP_ID = options["app-id"];
const OUT =
  options.out ?? `/tmp/noli-maestro-android-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const SDK = process.env.ANDROID_HOME ?? NodePath.join(process.env.HOME ?? "", "Android/Sdk");
const ADB = NodePath.join(SDK, "platform-tools/adb");

const run = (command: string, args: readonly string[], allowFailure = false) => {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.status === 0;
};
const adb = (...args: string[]) => run(ADB, ["-s", SERIAL, ...args]);
const adbOutput = (...args: string[]) =>
  NodeChildProcess.execFileSync(ADB, ["-s", SERIAL, ...args], { encoding: "utf8" }).trim();

const version = NodeChildProcess.execFileSync(options.maestro, ["--version"], {
  encoding: "utf8",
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
    `am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'Check the flaky test' -p ${APP_ID}`,
  );
  return maestro(`${pass.name}-share`, [NodePath.join(HERE, "share/share-draft.yaml")], pass);
}

NodeFS.mkdirSync(OUT, { recursive: true });
adb("wait-for-device");
// A fresh install: one from another key can't be updated in place.
run(ADB, ["-s", SERIAL, "uninstall", APP_ID], true);
adb("install", options.apk);

const fontScale = adbOutput("shell", "settings", "get", "system", "font_scale");
const results: Array<{ readonly name: string; readonly passed: boolean }> = [];
try {
  for (const pass of PASSES) {
    adb("shell", "settings", "put", "system", "font_scale", String(pass.fontScale));
    results.push({
      name: pass.name,
      passed: maestro(pass.name, [NodePath.join(HERE, "flows")], pass, pass.tags),
    });
    if (pass.share) results.push({ name: `${pass.name} share`, passed: shareDraft(pass) });
  }
} finally {
  adb("shell", "settings", "put", "system", "font_scale", fontScale === "null" ? "1.0" : fontScale);
}

for (const result of results) console.log(`${result.passed ? "passed" : "FAILED"}: ${result.name}`);
console.log(`reports and artifacts: ${OUT}`);
process.exit(results.every((result) => result.passed) ? 0 : 1);
