/** @jest-environment node */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { encodePng } from "../scripts/lib/screenshot-diff";

// scripts/brand-gallery.sh --update against fake adb and maestro: the reviewed
// baselines are replaced only by two complete capture sets.
const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "brand-gallery.sh");
const SECTIONS = [
  ...readFileSync(path.join(ROOT, "e2e", "brand-gallery.yaml"), "utf8").matchAll(
    /\bNAME:\s*([\w-]+)/g,
  ),
].map((match) => match[1]!);
const png = (shade: number) =>
  encodePng({ width: 2, height: 2, rgba: new Uint8Array(16).fill(shade) });

let root: string;
let baselines: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "brand-gallery-"));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "adb"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "adb"), 0o755);
  // Captures 1x1 sections for the appearance named in FAKE_<APPEARANCE>
  // ("all", a comma-separated list of sections, or "none") and exits with
  // FAKE_<APPEARANCE>_EXIT.
  writeFileSync(
    path.join(bin, "maestro"),
    `#!/usr/bin/env bash
out=""; platform=""; appearance=""
while [ $# -gt 0 ]; do
  case "$1" in
    --test-output-dir) out="$2"; shift;;
    -e) case "$2" in PLATFORM=*) platform="\${2#PLATFORM=}";; APPEARANCE=*) appearance="\${2#APPEARANCE=}";; esac; shift;;
  esac
  shift
done
var="FAKE_\${appearance^^}"; which="\${!var:-all}"
exitvar="\${var}_EXIT"
[ "$which" = all ] && which="${SECTIONS.join(",")}"
mkdir -p "$out/run/flow/takeScreenshot"
if [ "$which" != none ]; then
  for name in \${which//,/ }; do
    cp "${path.join(root, "new.png")}" "$out/run/flow/takeScreenshot/brand-$platform-$appearance-$name.png"
  done
fi
exit "\${!exitvar:-0}"
`,
  );
  chmodSync(path.join(bin, "maestro"), 0o755);
  writeFileSync(path.join(root, "new.png"), png(200));
  baselines = path.join(root, "baselines");
  for (const appearance of ["light", "dark"]) {
    mkdirSync(path.join(baselines, `android-${appearance}`), { recursive: true });
    for (const name of SECTIONS) {
      writeFileSync(path.join(baselines, `android-${appearance}`, `${name}.png`), png(50));
    }
  }
  cpSync(baselines, path.join(root, "reviewed"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs the script in the same output directory every time, with extra arguments. */
function gallery(args: string[], env: Record<string, string> = {}) {
  return spawnSync("bash", [SCRIPT, "android", "emulator-5554", path.join(root, "out"), ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
      BRAND_GALLERY_BASELINES: baselines,
      ...env,
    },
    timeout: 60_000,
  });
}

function update(env: Record<string, string> = {}) {
  return gallery(["--update"], env);
}

/** Every baseline file's bytes, by relative path. */
function snapshot(dir: string) {
  return Object.fromEntries(
    (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
      .filter((file) => file.endsWith(".png"))
      .sort()
      .map((file) => [file, readFileSync(path.join(dir, file)).toString("base64")]),
  );
}

describe("scripts/brand-gallery.sh --update", () => {
  it("replaces both baseline sets after two complete captures", () => {
    const result = update();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Updated android-light android-dark");
    const after = snapshot(baselines);
    expect(Object.keys(after)).toEqual(Object.keys(snapshot(path.join(root, "reviewed"))));
    expect(new Set(Object.values(after))).toEqual(new Set([png(200).toString("base64")]));
    expect(readdirSync(baselines).sort()).toEqual(["android-dark", "android-light"]);
  });

  it.each([
    ["Maestro fails in dark after capturing nothing", { FAKE_DARK: "none", FAKE_DARK_EXIT: "1" }],
    [
      "Maestro fails in dark after a partial capture",
      { FAKE_DARK: SECTIONS[0]!, FAKE_DARK_EXIT: "1" },
    ],
    ["a section is missing although Maestro passed", { FAKE_LIGHT: SECTIONS.slice(1).join(",") }],
  ])("leaves the reviewed baselines untouched when %s", (_case, env) => {
    const result = update(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Baselines left unchanged");
    expect(snapshot(baselines)).toEqual(snapshot(path.join(root, "reviewed")));
    expect(readdirSync(baselines).sort()).toEqual(["android-dark", "android-light"]);
  });

  it("names the missing section", () => {
    const result = update({ FAKE_LIGHT: SECTIONS.slice(1).join(",") });
    expect(result.stderr).toContain(`android-light: ${SECTIONS[0]}.png was not captured`);
  });

  // A reused output directory must not lend an
  // earlier run's captures to a later one.
  it("does not let an earlier run's captures complete an update in the same output directory", () => {
    expect(update().status).toBe(0);
    const afterFirst = snapshot(baselines);
    writeFileSync(path.join(root, "new.png"), png(120));
    const second = update({ FAKE_LIGHT: SECTIONS.slice(1).join(",") });
    expect(second.status).toBe(1);
    expect(second.stderr).toContain(`android-light: ${SECTIONS[0]}.png was not captured`);
    expect(snapshot(baselines)).toEqual(afterFirst);
  });
});

describe("scripts/brand-gallery.sh (compare)", () => {
  it("does not compare an earlier run's captures when this run captured nothing", () => {
    writeFileSync(path.join(root, "new.png"), png(50));
    const first = gallery([]);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(`${SECTIONS[0]}.png: identical`);
    const second = gallery([], { FAKE_LIGHT: "none" });
    expect(second.status).toBe(1);
    expect(second.stderr).toContain(`${SECTIONS[0]}.png: not captured`);
  });
});
