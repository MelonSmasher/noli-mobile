/**
 * Writes Android's adaptive icon layers from Noli's mark (`noli/assets/prod/logo.svg`, section 9.1):
 * the mark in its colours for the foreground, in white for the themed icon. The PNGs are committed;
 * rerun with Inkscape on PATH after the mark changes: `node scripts/generate-android-icons.mts`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const APP = NodePath.resolve(import.meta.dirname, "..");
const LOGO = NodePath.resolve(APP, "../../noli/assets/prod/logo.svg");
const SIZE = 432;
// Android masks the foreground to a 66 of 108 dp circle; the mark's bounding box stays inside it.
const MARK_WIDTH = SIZE * 0.52;

const logo = NodeFS.readFileSync(LOGO, "utf8");
const mark = /<g [^>]*>([\s\S]*)<\/g>/.exec(logo)?.[1];
if (mark === undefined) throw new Error(`No mark group in ${LOGO}.`);

// The mark's extent in its own units: the dots' left edge to the stem's tail, dot tops to the foot.
const box = { left: -2.5 - 5.18, top: 36 - 0.48, right: 86, bottom: 88 };
const scale = MARK_WIDTH / (box.right - box.left);
const centre = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
const placed = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
  `<g transform="translate(${SIZE / 2} ${SIZE / 2}) scale(${scale}) translate(${-centre.x} ${-centre.y})">${body}</g></svg>`;

const outputs: ReadonlyArray<readonly [string, string]> = [
  ["assets/android-icon-foreground.png", placed(mark)],
  [
    "assets/android-icon-mark.png",
    placed(mark.replaceAll(/fill="#[0-9A-Fa-f]{6}"/g, 'fill="#FFFFFF"')),
  ],
];

const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "noli-android-icons-"));
try {
  for (const [target, svg] of outputs) {
    const source = NodePath.join(scratch, `${NodePath.basename(target, ".png")}.svg`);
    NodeFS.writeFileSync(source, svg);
    NodeChildProcess.execFileSync("inkscape", [
      source,
      "--export-type=png",
      `--export-filename=${NodePath.join(APP, target)}`,
      `--export-width=${SIZE}`,
      `--export-height=${SIZE}`,
    ]);
    console.log(`wrote ${target}`);
  }
} finally {
  NodeFS.rmSync(scratch, { recursive: true, force: true });
}
