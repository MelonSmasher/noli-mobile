/** @jest-environment node */
import { existsSync } from "node:fs";
import path from "node:path";

import { LOGO_BODY_PATH } from "@melonsmasher/noli-presentation/brand";
import { Resvg } from "@resvg/resvg-js";

import { BRAND_SPLASH_LIGHT, BRAND_TILE, createAppConfig } from "../../app.config";
import {
  adaptiveBackgroundSvg,
  adaptiveForegroundSvg,
  adaptiveMonochromeSvg,
  BADGES,
  brandAssets,
  DARK,
  ICON_MARK_TRANSFORM,
  ICON_VARIANTS,
  iosIconSvg,
  LIGHT,
  rasterize,
} from "./brand-assets";
import { PROJECT_ROOT } from "./process";

/** RGBA pixels of a rendered SVG and its size. */
function pixels(svg: string) {
  const image = new Resvg(svg, {
    font: {
      fontFiles: [path.join(PROJECT_ROOT, "assets/fonts/JetBrainsMonoNLNerdFontMono-Regular.ttf")],
      loadSystemFonts: false,
    },
  }).render();
  const data = image.pixels;
  const at = (x: number, y: number) => {
    const i = (y * image.width + x) * 4;
    return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!] as const;
  };
  return { width: image.width, height: image.height, at };
}

const hex = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

describe("brand assets", () => {
  it("paint the desktop icon: Evergruv dark tile and the mark at the desktop transform", () => {
    expect(BRAND_TILE).toBe(DARK.bg);
    expect(BRAND_SPLASH_LIGHT).toBe(LIGHT.bg);
    expect([DARK.bg, DARK.body, DARK.accent]).toEqual(["#1D2021", "#DDC7A1", "#D8A657"]);
    expect([LIGHT.bg, LIGHT.body, LIGHT.accent]).toEqual(["#F5F5F2", "#5C6A72", "#8DA101"]);
    const svg = iosIconSvg("production", "light");
    expect(svg).toContain(`transform="${ICON_MARK_TRANSFORM}"`);
    expect(svg).toContain(`d="${LOGO_BODY_PATH}"`);
    const icon = pixels(svg);
    expect([icon.width, icon.height]).toEqual([1024, 1024]);
    // Full bleed: the corners are the opaque tile (iOS applies its own mask).
    expect(icon.at(2, 2)).toEqual([...hex(DARK.bg), 255]);
  });

  it("leave dark and tinted icons transparent behind the mark", () => {
    for (const appearance of ["dark", "tinted"] as const) {
      expect(pixels(iosIconSvg("production", appearance)).at(2, 1021)[3]).toBe(0);
    }
  });

  it("badge development and preview icons distinctly and leave production clean", () => {
    // On the ribbon 200 px in from the top-right corner, 45 px off its centre line (clear of the label).
    const probe = (variant: (typeof ICON_VARIANTS)[number]) =>
      pixels(iosIconSvg(variant, "light")).at(1024 - 141 + 32, 141 - 32);
    expect(probe("production")).toEqual([...hex(DARK.bg), 255]);
    expect(probe("development")).toEqual([...hex(BADGES.development!.color), 255]);
    expect(probe("preview")).toEqual([...hex(BADGES.preview!.color), 255]);
    expect(BADGES.development!.color).not.toBe(BADGES.preview!.color);
  });

  it("keep the adaptive mark inside the 66 dp safe zone and the ribbon inside the visible 72 dp", () => {
    const foreground = pixels(adaptiveForegroundSvg());
    const safe = (1024 * 33) / 108;
    let painted = 0;
    for (let y = 0; y < 1024; y += 2) {
      for (let x = 0; x < 1024; x += 2) {
        if (foreground.at(x, y)[3] === 0) continue;
        painted++;
        expect(Math.hypot(x - 512, y - 512)).toBeLessThan(safe);
      }
    }
    expect(painted).toBeGreaterThan(1000);

    const visible = (1024 * 36) / 108;
    for (const variant of ["development", "preview"] as const) {
      const background = pixels(adaptiveBackgroundSvg(variant));
      const [r, g, b] = hex(BADGES[variant]!.color);
      // The ribbon crosses the visible circle at 0.8 r on the diagonal.
      const d = (0.8 * visible) / Math.SQRT2;
      expect(background.at(Math.round(512 + d + 30), Math.round(512 - d + 30))).toEqual([
        r,
        g,
        b,
        255,
      ]);
    }
  });

  it("draw the themed (monochrome) layer in one colour: the mark body, plus the variant ribbon", () => {
    for (const variant of ICON_VARIANTS) {
      const mono = pixels(adaptiveMonochromeSvg(variant));
      const colours = new Set<string>();
      for (let y = 0; y < 1024; y += 4) {
        for (let x = 0; x < 1024; x += 4) {
          const [r, g, b, a] = mono.at(x, y);
          if (a === 255) colours.add(`${r},${g},${b}`);
        }
      }
      expect([...colours]).toEqual(["255,255,255"]);
    }
  });

  it("tell the variants apart in the themed (monochrome) layer", () => {
    // The launcher draws only this layer for themed icons, so the ribbon must be in it.
    const visible = (1024 * 36) / 108;
    const d = (0.8 * visible) / Math.SQRT2;
    const onRibbon = (variant: (typeof ICON_VARIANTS)[number]) =>
      pixels(adaptiveMonochromeSvg(variant)).at(Math.round(512 + d + 30), Math.round(512 - d + 30));
    expect(onRibbon("production")[3]).toBe(0);
    expect(onRibbon("development")).toEqual([255, 255, 255, 255]);
    expect(onRibbon("preview")).toEqual([255, 255, 255, 255]);
    // Development and preview differ by their cut-out label.
    const dev = rasterize(PROJECT_ROOT, adaptiveMonochromeSvg("development"));
    const preview = rasterize(PROJECT_ROOT, adaptiveMonochromeSvg("preview"));
    expect(dev.equals(preview)).toBe(false);
    const files = ICON_VARIANTS.map(
      (variant) =>
        createAppConfig({ APP_VARIANT: variant }, PROJECT_ROOT).android?.adaptiveIcon
          ?.monochromeImage,
    );
    expect(new Set(files).size).toBe(ICON_VARIANTS.length);
  });

  it("are all referenced by the app config and present on disk", () => {
    const referenced = new Set<string>();
    for (const variant of ICON_VARIANTS) {
      const config = createAppConfig({ APP_VARIANT: variant }, PROJECT_ROOT);
      const ios = config.ios?.icon;
      const adaptive = config.android?.adaptiveIcon;
      const splash = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-splash-screen");
      const splashOptions = (splash as [string, { image: string; dark: { image: string } }])[1];
      const files = [
        config.icon,
        ...(typeof ios === "object" ? [ios.light, ios.dark, ios.tinted] : [ios]),
        adaptive?.foregroundImage,
        adaptive?.backgroundImage,
        adaptive?.monochromeImage,
        splashOptions.image,
        splashOptions.dark.image,
      ];
      for (const file of files) {
        expect(file).toBeDefined();
        referenced.add(path.normalize(file!));
      }
      expect(config.icon).toContain(`icon-${variant}.png`);
    }
    const generated = brandAssets().map(({ file }) => path.normalize(file));
    expect([...referenced].sort()).toEqual([...generated].sort());
    for (const file of generated) expect(existsSync(path.join(PROJECT_ROOT, file))).toBe(true);
  });

  it("render deterministically", () => {
    const [first] = brandAssets();
    expect(rasterize(PROJECT_ROOT, first!.svg).equals(rasterize(PROJECT_ROOT, first!.svg))).toBe(
      true,
    );
  });
});
