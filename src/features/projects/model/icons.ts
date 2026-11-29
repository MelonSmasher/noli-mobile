import type { ProjectIconAsset } from "@melonsmasher/noli-contracts";

/*
 * Project icons as desktop validates and picks them (noli
 * app/src/lib/project-icon-cache.ts). A machine generates square PNG
 * variants for every badge size and density; the phone keeps them as given
 * and picks one per rendered size.
 */

/** The variant sizes a machine generates, in pixels. */
export const ICON_VARIANT_SIZES: readonly number[] = [16, 18, 26, 32, 36, 52, 54, 78];
const SIZES = new Set(ICON_VARIANT_SIZES);
const HASH = /^[a-f0-9]{64}$/;
const PNG_PREFIX = "data:image/png;base64,";
/** Desktop's bound on one data URL. */
const PNG_CHARACTERS = 128_000;

/** Default thumbnail side (`ProjectIconAsset.data_url`). */
const DEFAULT_SIZE = 32;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Signature, IHDR (25), the smallest IDAT (12 + data) and IEND (12). */
const PNG_MIN_BYTES = 8 + 25 + 13 + 12;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Decodes the first `count` bytes of canonical base64 (the caller checked the alphabet). */
function leadingBytes(body: string, count: number): number[] {
  const bytes: number[] = [];
  for (let index = 0; bytes.length < count && index + 4 <= body.length; index += 4) {
    const quad = [0, 1, 2, 3].map((offset) => ALPHABET.indexOf(body.charAt(index + offset)));
    const [a, b, c, d] = quad as [number, number, number, number];
    const word = (a << 18) | (b << 12) | (Math.max(c, 0) << 6) | Math.max(d, 0);
    bytes.push((word >> 16) & 0xff, (word >> 8) & 0xff, word & 0xff);
  }
  return bytes.slice(0, count);
}

/**
 * A PNG data URL's pixel size, or null unless it is one: bounded before any
 * decoding, canonical base64, the PNG signature and an IHDR chunk first.
 * Native image decoders never see anything else (a body too short to probe,
 * or GIF/JPEG bytes behind a PNG prefix, can fault in them).
 */
export function pngSize(value: unknown): { width: number; height: number } | null {
  if (typeof value !== "string" || value.length > PNG_CHARACTERS) return null;
  if (!value.startsWith(PNG_PREFIX)) return null;
  const body = value.slice(PNG_PREFIX.length);
  if (body.length % 4 !== 0 || !BASE64.test(body)) return null;
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  // Canonical: the bits a padded quad doesn't carry are zero.
  if (padding > 0) {
    const last = ALPHABET.indexOf(body.charAt(body.length - 1 - padding));
    if ((last & (padding === 2 ? 0x0f : 0x03)) !== 0) return null;
  }
  if ((body.length / 4) * 3 - padding < PNG_MIN_BYTES) return null;
  const bytes = leadingBytes(body, 24);
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null;
  const word = (at: number) =>
    ((bytes[at]! << 24) >>> 0) + (bytes[at + 1]! << 16) + (bytes[at + 2]! << 8) + bytes[at + 3]!;
  // IHDR: a 13-byte chunk named IHDR, then width and height.
  if (word(8) !== 13 || String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR") return null;
  return { width: word(16), height: word(20) };
}

/** A square PNG of exactly `side` pixels. */
function isPngOfSide(value: unknown, side: number): value is string {
  const size = pngSize(value);
  return size !== null && size.width === side && size.height === side;
}

/**
 * Only generated, bounded PNG variants are usable: one per known size, each
 * with its hash and a PNG of exactly that side, the 32 px default, and the
 * source hash. Answers and stored copies are both
 * checked (storage is untrusted, as on desktop).
 */
export function isProjectIconAsset(value: unknown): value is ProjectIconAsset {
  if (
    !isObject(value) ||
    typeof value.path !== "string" ||
    typeof value.source_hash !== "string" ||
    !HASH.test(value.source_hash) ||
    !Array.isArray(value.variants) ||
    value.variants.length !== SIZES.size
  ) {
    return false;
  }
  const seen = new Set<number>();
  for (const variant of value.variants as unknown[]) {
    if (
      !isObject(variant) ||
      typeof variant.size !== "number" ||
      !SIZES.has(variant.size) ||
      seen.has(variant.size) ||
      typeof variant.hash !== "string" ||
      !HASH.test(variant.hash)
    ) {
      return false;
    }
    seen.add(variant.size);
  }
  // The bytes last: each image is a PNG of the side it is declared as.
  if (!isPngOfSide(value.data_url, DEFAULT_SIZE)) return false;
  return (value.variants as { size: number; data_url: unknown }[]).every((variant) =>
    isPngOfSide(variant.data_url, variant.size),
  );
}

/**
 * The smallest variant at least as large as the badge in device pixels
 * (`points` × the screen's pixel ratio), else the largest one (desktop
 * `projectIconVariant`).
 */
export function projectIconVariant(
  asset: ProjectIconAsset,
  points: number,
  pixelRatio: number,
): string {
  const pixels = Math.ceil(
    Math.max(1, points) * Math.max(1, Number.isFinite(pixelRatio) ? pixelRatio : 1),
  );
  const variants = [...asset.variants].sort((a, b) => a.size - b.size);
  return (
    (variants.find((variant) => variant.size >= pixels) ?? variants.at(-1))?.data_url ??
    asset.data_url
  );
}

/** Two observations show the same image: same source and the same generated variants. */
export function sameIcon(a: ProjectIconAsset | null, b: ProjectIconAsset | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.source_hash !== b.source_hash || a.variants.length !== b.variants.length) {
    return false;
  }
  return a.variants.every((variant, index) => variant.hash === b.variants[index]?.hash);
}

/** The checkout identity an icon belongs to (desktop `ProjectIconCheckout`). */
export interface IconCheckout {
  readonly machineId: string;
  readonly projectId: string;
  readonly path: string;
  /** The repository's key across machines (`project.repository.key`), for the fleet fallback. */
  readonly repositoryKey: string | null;
  /** A clone in progress has no checkout to read an icon from yet. */
  readonly cloning: boolean;
}
