import { contractValidator } from "../../../storage/testing/schema";
import { STRESS_ICONS } from "../../inbox/stress/icons";
import {
  ICON_VARIANT_SIZES,
  isProjectIconAsset,
  pngSize,
  projectIconVariant,
  sameIcon,
} from "./icons";

const ICON = STRESS_ICONS.p0!;
const uriOf = (size: number) => ICON.variants.find((variant) => variant.size === size)!.data_url;

describe("project icon assets (desktop project-icon-cache.ts)", () => {
  it("are wire payloads the pinned contract accepts, at every generated size", () => {
    const validate = contractValidator("ProjectIconAsset");
    for (const asset of Object.values(STRESS_ICONS)) {
      expect(validate(asset)).toBe(true);
      expect(isProjectIconAsset(asset)).toBe(true);
      expect(asset.variants.map((variant) => variant.size)).toEqual(ICON_VARIANT_SIZES);
    }
  });

  it("accept only generated, bounded PNG variants, one per size", () => {
    expect(isProjectIconAsset(null)).toBe(false);
    expect(isProjectIconAsset({ ...ICON, source_hash: "A".repeat(64) })).toBe(false);
    expect(isProjectIconAsset({ ...ICON, variants: ICON.variants.slice(1) })).toBe(false);
    const duplicated = [...ICON.variants.slice(1), ICON.variants[1]!];
    expect(isProjectIconAsset({ ...ICON, variants: duplicated })).toBe(false);
    const svg = ICON.variants.map((variant, index) =>
      index === 0 ? { ...variant, data_url: "data:image/svg+xml;base64,PHN2Zy8+" } : variant,
    );
    expect(isProjectIconAsset({ ...ICON, variants: svg })).toBe(false);
    const huge = ICON.variants.map((variant, index) =>
      index === 0
        ? { ...variant, data_url: `data:image/png;base64,${"A".repeat(128_000)}` }
        : variant,
    );
    expect(isProjectIconAsset({ ...ICON, variants: huge })).toBe(false);
    const odd = ICON.variants.map((variant, index) =>
      index === 0 ? { ...variant, size: 17 } : variant,
    );
    expect(isProjectIconAsset({ ...ICON, variants: odd })).toBe(false);
  });

  it("accept only real PNGs of the declared side (review P1: native decoders never see anything else)", () => {
    const withUrl = (dataUrl: string, index = 0) => ({
      ...ICON,
      variants: ICON.variants.map((variant, at) =>
        at === index ? { ...variant, data_url: dataUrl } : variant,
      ),
    });
    const png = (bytes: number[]) =>
      `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
    // One byte: iOS's GIF probe reads six and faults.
    expect(pngSize("data:image/png;base64,AA==")).toBeNull();
    expect(isProjectIconAsset(withUrl("data:image/png;base64,AA=="))).toBe(false);
    expect(isProjectIconAsset({ ...ICON, data_url: "data:image/png;base64,AA==" })).toBe(false);
    // GIF bytes behind a PNG prefix.
    const gif = [...Buffer.from("GIF89a"), 16, 0, 16, 0, ...new Array<number>(80).fill(0)];
    expect(pngSize(png(gif))).toBeNull();
    expect(isProjectIconAsset(withUrl(png(gif)))).toBe(false);
    // A PNG signature without its IHDR chunk first.
    const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    expect(pngSize(png([...header, ...new Array<number>(80).fill(0)]))).toBeNull();
    // Not strict base64: whitespace, a stray character, non-canonical padding bits.
    const body = uriOf(16).slice("data:image/png;base64,".length);
    expect(pngSize(`data:image/png;base64,${body.slice(0, 8)}\n${body.slice(8)}`)).toBeNull();
    expect(pngSize(`data:image/png;base64,${body.slice(0, -4)}*AAA`)).toBeNull();
    const padded = Buffer.from(body, "base64").subarray(0, 61).toString("base64");
    expect(padded.endsWith("=")).toBe(true);
    const sloppy = padded.slice(0, -3) + "B" + padded.slice(-2);
    expect(pngSize(`data:image/png;base64,${padded}`)).not.toBeNull();
    expect(pngSize(`data:image/png;base64,${sloppy}`)).toBeNull();
    // A real PNG of another side than the one declared.
    expect(pngSize(uriOf(18))).toEqual({ width: 18, height: 18 });
    expect(isProjectIconAsset(withUrl(uriOf(18), 0))).toBe(false);
    expect(isProjectIconAsset({ ...ICON, data_url: uriOf(78) })).toBe(false);
    // The length cap holds before any decoding.
    expect(pngSize(`data:image/png;base64,${"A".repeat(128_000)}`)).toBeNull();
  });

  it("pick the smallest variant covering the badge in device pixels", () => {
    // 20 pt badges: 20 px, 40 px, 60 px.
    expect(projectIconVariant(ICON, 20, 1)).toBe(uriOf(26));
    expect(projectIconVariant(ICON, 20, 2)).toBe(uriOf(52));
    expect(projectIconVariant(ICON, 20, 3)).toBe(uriOf(78));
    // 28 pt options at 3x need 84 px: the largest there is.
    expect(projectIconVariant(ICON, 28, 3)).toBe(uriOf(78));
    // 14 pt inline at 2.625 (a Pixel): 37 px.
    expect(projectIconVariant(ICON, 14, 2.625)).toBe(uriOf(52));
    expect(projectIconVariant(ICON, 18, 1)).toBe(uriOf(18));
    expect(projectIconVariant(ICON, 16, Number.NaN)).toBe(uriOf(16));
  });

  it("compare by source and variants, not by reference", () => {
    expect(sameIcon(ICON, structuredClone(ICON))).toBe(true);
    expect(sameIcon(ICON, STRESS_ICONS.p1!)).toBe(false);
    expect(sameIcon(null, null)).toBe(true);
    expect(sameIcon(ICON, null)).toBe(false);
  });
});
