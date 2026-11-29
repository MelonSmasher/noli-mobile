import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  LOGO_BODY_PATH,
  LOGO_TRAIL_DOTS,
  LOGO_VIEWBOX,
} from "@melonsmasher/noli-presentation/brand";
import { evergruvTheme, paletteFor } from "@melonsmasher/noli-presentation/themes";
import { Resvg } from "@resvg/resvg-js";

/**
 * App icons, adaptive icons and splash images, drawn from the
 * presentation package's logo geometry and the Evergruv palette and
 * rasterized with resvg. `bun scripts/brand-assets.ts generate` writes them to
 * assets/brand/; `check` re-renders and fails on any difference, so the
 * committed PNGs are always this file's output.
 */

export type IconVariant = "development" | "preview" | "production";
export const ICON_VARIANTS: readonly IconVariant[] = ["development", "preview", "production"];

export const ASSET_DIR = "assets/brand";
const FONT_FILE = "assets/fonts/JetBrainsMonoNLNerdFontMono-Regular.ttf";
const FONT_FAMILY = "JetBrainsMonoNL Nerd Font Mono";

const theme = evergruvTheme();
function palette(appearance: "light" | "dark") {
  const variant = theme.variants.find((v) => v.appearance === appearance);
  if (!variant) throw new Error(`Evergruv has no ${appearance} variant`);
  const colors = paletteFor(variant);
  const pick = (name: string) => {
    const value = colors[name];
    if (!value) throw new Error(`Evergruv ${appearance} has no ${name}`);
    return value.toUpperCase();
  };
  // The icon and splash paint the logo opaque: --text is --noli-logo-body without its alpha.
  return {
    bg: pick("--bg"),
    body: pick("--text"),
    accent: pick("--accent"),
    bad: pick("--bad"),
    info: pick("--info"),
  };
}
export const DARK = palette("dark");
export const LIGHT = palette("light");

/** Variant badge: development and preview builds are told apart on the home screen. */
export const BADGES: Readonly<Record<IconVariant, { label: string; color: string } | null>> = {
  development: { label: "DEV", color: DARK.bad },
  preview: { label: "PREVIEW", color: DARK.info },
  production: null,
};

const BOX = LOGO_VIEWBOX.mark;

/** The mark's viewBox scaled to `size` px with its top-left corner at (x, y). */
export function markTransform(x: number, y: number, size: number): string {
  const scale = size / BOX.w;
  return `translate(${x} ${y}) scale(${scale}) translate(${-BOX.x} ${-BOX.y})`;
}

/**
 * The desktop app icon's placement (app/src-tauri/icons/icon.svg): the mark
 * 634.88 px wide, centred on a 1024 tile.
 */
export const ICON_MARK_TRANSFORM =
  "translate(194.56 194.56) scale(6.234705) translate(11.75 -11.09)";
/** Mark size relative to the tile in the desktop icon (634.88 / 1024). */
const ICON_MARK_SCALE = 6.234705;

interface MarkPaint {
  readonly body: string;
  readonly accent: string | null;
}

function mark({ body, accent }: MarkPaint, transform: string): string {
  const { near, far } = LOGO_TRAIL_DOTS;
  const dots = accent
    ? `<circle cx="${near.cx}" cy="${near.cy}" r="${near.r}" fill="${accent}"/>` +
      `<circle cx="${far.cx}" cy="${far.cy}" r="${far.r}" fill="${accent}"/>`
    : "";
  return `<g transform="${transform}"><path fill="${body}" fill-rule="evenodd" d="${LOGO_BODY_PATH}"/>${dots}</g>`;
}

const svg = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;

/**
 * A diagonal ribbon across the top-right corner, its centre line `distance`
 * px from the corner along the diagonal: clear of the mark and of the OS's
 * corner rounding. Returns the band path and the label, painted in `text`.
 */
function ribbonParts(
  size: number,
  distance: number,
  width: number,
  label: string,
  text: string,
  fontSize: number,
) {
  const c = size - distance * Math.SQRT2; // the centre line is x − y = c
  const half = (width / 2) * Math.SQRT2;
  const band = `M${c - half} 0L${size} ${size - c + half}L${size} ${size - c - half}L${c + half} 0Z`;
  const cx = size - distance / Math.SQRT2;
  const cy = distance / Math.SQRT2;
  return {
    band,
    label:
      `<text x="${cx}" y="${cy}" transform="rotate(45 ${cx} ${cy})" text-anchor="middle" dominant-baseline="central" ` +
      `font-family="${FONT_FAMILY}" font-size="${fontSize}" letter-spacing="2" fill="${text}">${label}</text>`,
  };
}

function ribbon(
  size: number,
  distance: number,
  width: number,
  badge: { label: string; color: string },
  text: string,
  fontSize: number,
) {
  const { band, label } = ribbonParts(size, distance, width, badge.label, text, fontSize);
  return `<path d="${band}" fill="${badge.color}"/>${label}`;
}

/** iOS: full-bleed 1024 squares (the OS applies the mask), plus dark and tinted appearances. */
export function iosIconSvg(variant: IconVariant, appearance: "light" | "dark" | "tinted"): string {
  const badge = BADGES[variant];
  // Tinted icons are greyscale; iOS tints them by luminance.
  const paint: MarkPaint =
    appearance === "tinted"
      ? { body: "#FFFFFF", accent: "#B3B3B3" }
      : { body: DARK.body, accent: DARK.accent };
  // Dark and tinted icons sit on the system's own backdrop.
  const tile = appearance === "light" ? `<rect width="1024" height="1024" fill="${DARK.bg}"/>` : "";
  const tag = badge
    ? ribbon(
        1024,
        200,
        110,
        appearance === "tinted" ? { ...badge, color: "#808080" } : badge,
        appearance === "tinted" ? "#000000" : DARK.bg,
        64,
      )
    : "";
  return svg(1024, tile + mark(paint, ICON_MARK_TRANSFORM) + tag);
}

/**
 * Android adaptive icon layers on a 1024 px canvas (108 dp). The launcher
 * shows the central 72 dp and guarantees the central 66 dp circle; the mark
 * keeps the desktop icon's size relative to the visible area.
 */
const ADAPTIVE = 1024;
const ADAPTIVE_VISIBLE = (ADAPTIVE * 72) / 108;
const ADAPTIVE_MARK = BOX.w * ICON_MARK_SCALE * (ADAPTIVE_VISIBLE / 1024);
const ADAPTIVE_TRANSFORM = markTransform(
  (ADAPTIVE - ADAPTIVE_MARK) / 2,
  (ADAPTIVE - ADAPTIVE_MARK) / 2,
  ADAPTIVE_MARK,
);

export function adaptiveForegroundSvg(): string {
  return svg(ADAPTIVE, mark({ body: DARK.body, accent: DARK.accent }, ADAPTIVE_TRANSFORM));
}

/** Ribbon centre line at 0.8 r from the adaptive icon's centre: inside a circular mask, clear of the mark. */
const ADAPTIVE_RIBBON_DISTANCE = (ADAPTIVE / 2) * Math.SQRT2 - 0.8 * (ADAPTIVE_VISIBLE / 2);
const ADAPTIVE_RIBBON_WIDTH = 80;
const ADAPTIVE_RIBBON_FONT = 48;

/**
 * Android 13+ themed icons: the launcher draws this layer alone in one
 * colour, so the variant ribbon is drawn here too, its label cut out of the
 * band (themed icons have no second colour for the text).
 */
export function adaptiveMonochromeSvg(variant: IconVariant): string {
  const body = mark({ body: "#FFFFFF", accent: null }, ADAPTIVE_TRANSFORM);
  const badge = BADGES[variant];
  if (!badge) return svg(ADAPTIVE, body);
  const { band, label } = ribbonParts(
    ADAPTIVE,
    ADAPTIVE_RIBBON_DISTANCE,
    ADAPTIVE_RIBBON_WIDTH,
    badge.label,
    "#000000",
    ADAPTIVE_RIBBON_FONT,
  );
  const cutout =
    `<defs><mask id="ribbon" maskUnits="userSpaceOnUse" x="0" y="0" width="${ADAPTIVE}" height="${ADAPTIVE}">` +
    `<path d="${band}" fill="#FFFFFF"/>${label}</mask></defs>` +
    `<rect width="${ADAPTIVE}" height="${ADAPTIVE}" fill="#FFFFFF" mask="url(#ribbon)"/>`;
  return svg(ADAPTIVE, body + cutout);
}

/** The background layer: the tile colour, with the variant ribbon inside the visible circle. */
export function adaptiveBackgroundSvg(variant: IconVariant): string {
  const badge = BADGES[variant];
  const tag = badge
    ? ribbon(
        ADAPTIVE,
        ADAPTIVE_RIBBON_DISTANCE,
        ADAPTIVE_RIBBON_WIDTH,
        badge,
        DARK.bg,
        ADAPTIVE_RIBBON_FONT,
      )
    : "";
  return svg(ADAPTIVE, `<rect width="${ADAPTIVE}" height="${ADAPTIVE}" fill="${DARK.bg}"/>${tag}`);
}

/** Splash: the mark alone on transparency; the splash background colour comes from the config. */
export function splashSvg(appearance: "light" | "dark"): string {
  const colors = appearance === "dark" ? DARK : LIGHT;
  return svg(1024, mark({ body: colors.body, accent: colors.accent }, markTransform(0, 0, 1024)));
}

export interface BrandAsset {
  /** Path relative to the project root. */
  readonly file: string;
  readonly svg: string;
}

export function brandAssets(): BrandAsset[] {
  const assets: BrandAsset[] = [];
  for (const variant of ICON_VARIANTS) {
    assets.push({ file: `${ASSET_DIR}/icon-${variant}.png`, svg: iosIconSvg(variant, "light") });
    assets.push({
      file: `${ASSET_DIR}/icon-${variant}-dark.png`,
      svg: iosIconSvg(variant, "dark"),
    });
    assets.push({
      file: `${ASSET_DIR}/icon-${variant}-tinted.png`,
      svg: iosIconSvg(variant, "tinted"),
    });
    assets.push({
      file: `${ASSET_DIR}/adaptive-background-${variant}.png`,
      svg: adaptiveBackgroundSvg(variant),
    });
    assets.push({
      file: `${ASSET_DIR}/adaptive-monochrome-${variant}.png`,
      svg: adaptiveMonochromeSvg(variant),
    });
  }
  assets.push({ file: `${ASSET_DIR}/adaptive-foreground.png`, svg: adaptiveForegroundSvg() });
  assets.push({ file: `${ASSET_DIR}/splash-light.png`, svg: splashSvg("light") });
  assets.push({ file: `${ASSET_DIR}/splash-dark.png`, svg: splashSvg("dark") });
  return assets;
}

export function rasterize(root: string, svgText: string): Buffer {
  const resvg = new Resvg(svgText, {
    font: {
      fontFiles: [path.join(root, FONT_FILE)],
      loadSystemFonts: false,
      defaultFontFamily: FONT_FAMILY,
    },
  });
  return Buffer.from(resvg.render().asPng());
}

/** Files whose committed bytes differ from a fresh render (missing files included). */
export function staleAssets(root: string): string[] {
  return brandAssets()
    .filter(({ file, svg: text }) => {
      let committed: Buffer;
      try {
        committed = readFileSync(path.join(root, file));
      } catch {
        return true;
      }
      return !committed.equals(rasterize(root, text));
    })
    .map(({ file }) => file);
}

export function main(root: string, argv: readonly string[]): number {
  const command = argv[0];
  if (command === "generate") {
    for (const { file, svg: text } of brandAssets()) {
      writeFileSync(path.join(root, file), rasterize(root, text));
      console.log(`wrote ${file}`);
    }
    return 0;
  }
  if (command === "check") {
    const stale = staleAssets(root);
    for (const file of stale) console.error(`brand asset out of date: ${file}`);
    if (stale.length > 0) {
      console.error("Run `bun scripts/brand-assets.ts generate` and commit the result.");
      return 1;
    }
    console.log(`Brand assets: ${brandAssets().length} files match their sources.`);
    return 0;
  }
  console.error("usage: bun scripts/brand-assets.ts generate|check");
  return 2;
}
