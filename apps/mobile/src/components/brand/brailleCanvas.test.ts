import { BRAILLE_DOTS } from "@noli/shared/brand/braille";
import { describe, expect, it } from "vite-plus/test";

import { brailleCanvas, HALO_RADIUS } from "./brailleCanvas";

/** Where a viewBox point lands on the canvas, under `xMidYMid meet`. */
function place(canvas: ReturnType<typeof brailleCanvas>, x: number, y: number) {
  const [minX, minY, width, height] = canvas.viewBox.split(" ").map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const scale = Math.min(canvas.width / width, canvas.height / height);
  const left = (canvas.width - width * scale) / 2;
  const top = (canvas.height - height * scale) / 2;
  return {
    x: left + (x - minX) * scale + canvas.margin,
    y: top + (y - minY) * scale + canvas.margin,
  };
}

describe("brailleCanvas", () => {
  it.each([12, 13, 14, 15, 18, 20, 21, 13.5])(
    "keeps a halo's glyph where it is without one, and fits every halo, at %s pt",
    (size) => {
      const plain = brailleCanvas(size, false);
      const halo = brailleCanvas(size, true);
      // react-native-svg rounds its size down: whole points, so the margins give back exactly.
      for (const value of [halo.width, halo.height, halo.margin]) {
        expect(Number.isInteger(value)).toBe(true);
      }
      expect(halo.width + 2 * halo.margin).toBe(plain.width);
      expect(halo.height + 2 * halo.margin).toBe(plain.height);
      for (const { cx, cy } of BRAILLE_DOTS) {
        const before = place(plain, cx, cy);
        const after = place(halo, cx, cy);
        expect(after.x).toBeCloseTo(before.x, 6);
        expect(after.y).toBeCloseTo(before.y, 6);
        for (const [dx, dy] of [
          [-HALO_RADIUS, 0],
          [HALO_RADIUS, 0],
          [0, -HALO_RADIUS],
          [0, HALO_RADIUS],
        ] as const) {
          const edge = place(halo, cx + dx, cy + dy);
          expect(edge.x).toBeGreaterThanOrEqual(halo.margin + 0.25 - 1e-9);
          expect(edge.x).toBeLessThanOrEqual(halo.width + halo.margin - 0.25 + 1e-9);
          expect(edge.y).toBeGreaterThanOrEqual(halo.margin + 0.25 - 1e-9);
          expect(edge.y).toBeLessThanOrEqual(halo.height + halo.margin - 0.25 + 1e-9);
        }
      }
    },
  );

  it("draws a glyph too small to scale without a halo's canvas", () => {
    expect(brailleCanvas(1, true)).toEqual({
      width: 0,
      height: 1,
      viewBox: "0 0 10 18",
      margin: 0,
    });
  });

  it("leaves a glyph without a halo as the cell's own viewBox", () => {
    expect(brailleCanvas(13, false)).toEqual({
      width: 7,
      height: 13,
      viewBox: "0 0 10 18",
      margin: 0,
    });
  });
});
