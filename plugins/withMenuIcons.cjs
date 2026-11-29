// @ts-check
const { mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const { withDangerousMod } = require("expo/config-plugins");

/**
 * Noli icons that native menus show beside an item: every
 * entry of the thread menu, the Tasks entry with its project's forge mark as
 * desktop's dock does, and the Changes screen's Git menu (branch, commit,
 * push, review). Native menu actions take only named native
 * images, so these are generated at prebuild from Noli's own artwork, the
 * same paths NoliIcon draws, rather than SF Symbols on one platform and
 * Material on the other: an asset-catalog SVG on iOS, a vector drawable on
 * Android. src/ui/menu-images.ts names them.
 */
const MENU_ICONS = /** @type {const} */ ([
  "gitlab",
  "github",
  "tasks",
  "search",
  "terminal",
  "ghost",
  "brain",
  "radio",
  "branch",
  "check",
  "up",
  "pr",
]);
const PREFIX = "noli_menu_";

/**
 * Noli's icons, read from the presentation package's pinned install (the
 * radio is desktop's rail icon).
 * @returns {{ ICONS: Record<string, SvgNode[]>; ICON_VIEWBOX: string }}
 */
function loadIcons() {
  const root = path.dirname(require.resolve("@melonsmasher/noli-presentation/package.json"));
  const presentation = require(path.join(root, "brand/icons.js"));
  return { ICONS: presentation.ICONS, ICON_VIEWBOX: presentation.ICON_VIEWBOX };
}

/**
 * A menu icon's artwork; a name with none fails the prebuild.
 * @param {Record<string, SvgNode[]>} icons
 * @param {string} name
 */
function glyph(icons, name) {
  const nodes = icons[name];
  if (!nodes) throw new Error(`withMenuIcons: no artwork for menu icon "${name}"`);
  return nodes;
}

/**
 * @typedef {{ tag: string; attrs: Record<string, string> }} SvgNode
 */

/** @param {number} value */
const n = (value) => String(Math.round(value * 1000) / 1000);

/**
 * One glyph element as SVG path data: paths as they are, rounded rects as
 * lines and arcs (Android's vector drawables draw only paths).
 * @param {SvgNode} node
 */
function pathData(node) {
  const a = node.attrs;
  if (node.tag === "path") return a.d;
  if (node.tag === "rect") {
    const x = Number(a.x ?? 0);
    const y = Number(a.y ?? 0);
    const w = Number(a.width);
    const h = Number(a.height);
    const r = Math.min(Number(a.rx ?? a.ry ?? 0), w / 2, h / 2);
    if (r === 0) return `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}z`;
    return [
      `M${n(x + r)} ${n(y)}`,
      `h${n(w - 2 * r)}`,
      `a${n(r)} ${n(r)} 0 0 1 ${n(r)} ${n(r)}`,
      `v${n(h - 2 * r)}`,
      `a${n(r)} ${n(r)} 0 0 1 ${n(-r)} ${n(r)}`,
      `h${n(-(w - 2 * r))}`,
      `a${n(r)} ${n(r)} 0 0 1 ${n(-r)} ${n(-r)}`,
      `v${n(-(h - 2 * r))}`,
      `a${n(r)} ${n(r)} 0 0 1 ${n(r)} ${n(-r)}z`,
    ].join("");
  }
  if (node.tag === "circle") {
    const cx = Number(a.cx);
    const cy = Number(a.cy);
    const r = Number(a.r);
    return `M${n(cx - r)} ${n(cy)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0z`;
  }
  throw new Error(`withMenuIcons: unsupported <${node.tag}> in a menu icon`);
}

/**
 * How a glyph element is painted, as NoliIcon draws it: the icon box strokes
 * every element in the icon colour and fills none, unless the element sets
 * its own `fill` or `stroke` (the ghost's eyes: `fill="currentColor"`,
 * `stroke="none"`). Any colour other than "none" is the icon colour; the
 * icons are one colour.
 * @param {SvgNode} node
 */
function paint(node) {
  const { fill, stroke } = node.attrs;
  return {
    filled: fill !== undefined && fill !== "none",
    stroked: stroke !== "none",
  };
}

/**
 * The glyph as a standalone SVG for an iOS asset catalog: stroked 1.3 wide
 * with round caps and joins like NoliIcon, black, rendered as a template so
 * the menu tints it. Filled or unstroked elements say so on their path.
 * @param {readonly SvgNode[]} nodes
 * @param {string} viewBox
 */
function menuIconSvg(nodes, viewBox) {
  const paths = nodes
    .map((node) => {
      const { filled, stroked } = paint(node);
      const style = `${filled ? ' fill="#000000"' : ""}${stroked ? "" : ' stroke="none"'}`;
      return `  <path d="${pathData(node)}"${style}/>`;
    })
    .join("\n");
  const [, , width, height] = viewBox.split(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}" fill="none" stroke="#000000" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
${paths}
</svg>
`;
}

const ANDROID_COLOUR = "?android:attr/textColorPrimary";

/**
 * The glyph as an Android vector drawable, 24 dp, in the theme's primary
 * text colour: stroked elements as strokes, filled ones as fills.
 * @param {readonly SvgNode[]} nodes
 * @param {string} viewBox
 */
function menuIconVector(nodes, viewBox) {
  const [, , width, height] = viewBox.split(" ");
  const paths = nodes
    .map((node) => {
      const { filled, stroked } = paint(node);
      const lines = [
        `android:pathData="${pathData(node)}"`,
        `android:fillColor="${filled ? ANDROID_COLOUR : "#00000000"}"`,
        ...(stroked
          ? [
              `android:strokeColor="${ANDROID_COLOUR}"`,
              'android:strokeWidth="1.3"',
              'android:strokeLineCap="round"',
              'android:strokeLineJoin="round"',
            ]
          : []),
      ];
      return `    <path\n${lines.map((line) => `        ${line}`).join("\n")} />`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by plugins/withMenuIcons.cjs from @melonsmasher/noli-presentation's icons. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="${width}"
    android:viewportHeight="${height}">
${paths}
</vector>
`;
}

const IMAGESET_CONTENTS = `${JSON.stringify(
  {
    images: [{ filename: "icon.svg", idiom: "universal" }],
    info: { author: "xcode", version: 1 },
    properties: {
      "preserves-vector-representation": true,
      "template-rendering-intent": "template",
    },
  },
  null,
  2,
)}\n`;

/** @type {import("expo/config-plugins").ConfigPlugin} */
function withMenuIcons(config) {
  config = withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const { ICONS, ICON_VIEWBOX } = loadIcons();
      const { platformProjectRoot, projectName } = modConfig.modRequest;
      const assets = path.join(platformProjectRoot, projectName ?? "", "Images.xcassets");
      for (const name of MENU_ICONS) {
        const set = path.join(assets, `${PREFIX}${name}.imageset`);
        mkdirSync(set, { recursive: true });
        writeFileSync(path.join(set, "icon.svg"), menuIconSvg(glyph(ICONS, name), ICON_VIEWBOX));
        writeFileSync(path.join(set, "Contents.json"), IMAGESET_CONTENTS);
      }
      return modConfig;
    },
  ]);
  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const { ICONS, ICON_VIEWBOX } = loadIcons();
      const drawable = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app/src/main/res/drawable",
      );
      mkdirSync(drawable, { recursive: true });
      for (const name of MENU_ICONS) {
        writeFileSync(
          path.join(drawable, `${PREFIX}${name}.xml`),
          menuIconVector(glyph(ICONS, name), ICON_VIEWBOX),
        );
      }
      return modConfig;
    },
  ]);
}

module.exports = withMenuIcons;
module.exports.MENU_ICONS = MENU_ICONS;
module.exports.PREFIX = PREFIX;
module.exports.loadIcons = loadIcons;
module.exports.menuIconSvg = menuIconSvg;
module.exports.menuIconVector = menuIconVector;
module.exports.pathData = pathData;
