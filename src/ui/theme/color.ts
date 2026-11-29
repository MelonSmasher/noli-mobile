/**
 * Colour arithmetic for the mobile theme adapter. Everything here is pure so the
 * contrast guarantees can be unit-tested for every bundled theme.
 */

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0..1 */
  readonly a: number;
}

const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

const HEX = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const RGB_FN = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

/** Parses #RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb()/rgba() and `transparent` (native views use it). */
export function parseColor(value: string): Rgba | null {
  const text = value.trim();
  if (text.toLowerCase() === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = HEX.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = RGB_FN.exec(text);
  if (fn) {
    const channel = (v: string | undefined) => Math.min(255, Math.max(0, Number(v)));
    const alpha = fn[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(fn[4])));
    return { r: channel(fn[1]), g: channel(fn[2]), b: channel(fn[3]), a: alpha };
  }
  return null;
}

/** Like parseColor, for values that must be colours; a malformed one is a theme bug. */
export function requireColor(value: string, what: string): Rgba {
  const parsed = parseColor(value);
  if (!parsed) throw new Error(`${what} is not a colour: ${JSON.stringify(value)}`);
  return parsed;
}

export function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: 1 };
}

/** Composites a translucent colour onto the opaque surface it sits on. */
export function over(color: Rgba, base: Rgba): Rgba {
  return mix(base, color, color.a);
}

export function toHex(c: Rgba): string {
  return `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

export function toRgba(c: Rgba, alpha = c.a): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Number(alpha.toFixed(3))})`;
}

export function luminance(c: Rgba): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG 2 contrast ratio of two opaque colours. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const minimumContrast = (color: Rgba, surfaces: readonly Rgba[]) =>
  Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));

/**
 * Binary search for the smallest step from `color` toward `target` that reaches
 * `minimum` on every surface; null when even `target` does not.
 */
function searchToward(
  color: Rgba,
  target: Rgba,
  surfaces: readonly Rgba[],
  minimum: number,
): Rgba | null {
  if (minimumContrast(target, surfaces) < minimum) return null;
  let readable = target;
  let lower = 0;
  let upper = 1;
  for (let step = 0; step < 16; step += 1) {
    const amount = (lower + upper) / 2;
    const candidate: Rgba = {
      r: Math.round(color.r + (target.r - color.r) * amount),
      g: Math.round(color.g + (target.g - color.g) * amount),
      b: Math.round(color.b + (target.b - color.b) * amount),
      a: 1,
    };
    if (minimumContrast(candidate, surfaces) >= minimum) {
      readable = candidate;
      upper = amount;
    } else {
      lower = amount;
    }
  }
  return readable;
}

/**
 * Returns `color` (made opaque over the first surface) when it reaches
 * `minimum` contrast on every surface; otherwise the closest colour toward
 * `preferred` (the theme's text colour) that does, and failing that the closest
 * toward black or white. Surfaces must be opaque.
 *
 * Adapted from T3 Code `themeColorWithContrast` (apps/mobile/src/lib/mobileTheme.ts),
 * Copyright (c) 2026 T3 Tools Inc., MIT License. Changed to search toward the
 * theme's text colour first and to take parsed colours.
 */
export function withContrast(
  color: Rgba,
  surfaces: readonly Rgba[],
  preferred: Rgba,
  minimum = 4.5,
): Rgba {
  const [first] = surfaces;
  if (!first) throw new Error("withContrast needs at least one surface");
  const opaque = color.a < 1 ? over(color, first) : color;
  if (minimumContrast(opaque, surfaces) >= minimum) return opaque;
  const viaPreferred = searchToward(opaque, preferred, surfaces, minimum);
  if (viaPreferred) return viaPreferred;
  const extreme =
    minimumContrast(BLACK, surfaces) >= minimumContrast(WHITE, surfaces) ? BLACK : WHITE;
  return searchToward(opaque, extreme, surfaces, minimum) ?? extreme;
}
