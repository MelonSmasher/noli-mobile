import { mix, requireColor, toRgba } from "../ui/theme/color";

/**
 * The two CSS colour operations desktop's brand styles use, on top of the
 * theme's colour arithmetic.
 */

/** CSS `color-mix(in srgb, a p, b)` for theme colours: `p` (0–1) of `a`. */
export function colorMix(a: string, p: number, b: string): string {
  const ca = requireColor(a, "color-mix input");
  const cb = requireColor(b, "color-mix input");
  return toRgba(mix(cb, ca, p), cb.a + (ca.a - cb.a) * p);
}

/** `color` at `alpha` of its own opacity: `color-mix(in srgb, color α, transparent)`. */
export function fade(color: string, alpha: number): string {
  const c = requireColor(color, "faded colour");
  return toRgba(c, c.a * alpha);
}

/** CSS `hsl(h s l)` with `s` and `l` in 0–1, opaque. */
export function hsl(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return toRgba({ r: channel(0), g: channel(8), b: channel(4), a: 1 });
}
