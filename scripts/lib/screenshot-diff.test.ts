/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import { compareImages, decodePng, encodePng, type Image } from "./screenshot-diff";

const BASELINE = path.resolve(
  __dirname,
  "..",
  "..",
  "e2e",
  "baselines",
  "brand",
  "android-light",
  "thinking-effort.png",
);

function solid(width: number, height: number, rgba: [number, number, number, number]): Image {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, rgba: data };
}

describe("screenshot comparison", () => {
  it("round-trips an image through PNG encoding", () => {
    const image = solid(3, 2, [12, 34, 56, 255]);
    image.rgba.set([200, 100, 0, 255], 4);
    expect(decodePng(encodePng(image))).toEqual(image);
  });

  it("finds a recorded baseline identical to itself", () => {
    const image = decodePng(readFileSync(BASELINE));
    expect(compareImages(image, image).differing).toBe(0);
  });

  it("counts a single changed pixel and marks it in the diff", () => {
    const expected = solid(4, 4, [10, 10, 10, 255]);
    const actual = solid(4, 4, [10, 10, 10, 255]);
    actual.rgba.set([10, 10, 11, 255], (2 * 4 + 1) * 4);
    const result = compareImages(expected, actual);
    expect(result.differing).toBe(1);
    expect(Array.from(result.diff.rgba.subarray((2 * 4 + 1) * 4, (2 * 4 + 2) * 4))).toEqual([
      255, 0, 0, 255,
    ]);
  });

  // The regression this exists for: desktop's --panel-raised brain base
  // (#f5f5f2 in Evergruv light) drawn with --panel (#ebebe4) instead. Maestro's
  // assertScreenshot passes that at 100 %; this must not.
  it("catches the EffortBrain base drawn one palette step off", () => {
    const baseline = decodePng(readFileSync(BASELINE));
    const recoloured = { ...baseline, rgba: Uint8Array.from(baseline.rgba) };
    let recolouredPixels = 0;
    for (let i = 0; i < recoloured.rgba.length; i += 4) {
      const [r, g, b] = recoloured.rgba.subarray(i, i + 3);
      if (r === 0xf5 && g === 0xf5 && b === 0xf2) {
        recoloured.rgba.set([0xeb, 0xeb, 0xe4], i);
        recolouredPixels++;
      }
    }
    expect(recolouredPixels).toBeGreaterThan(0);
    expect(compareImages(baseline, recoloured).differing).toBe(recolouredPixels);
  });

  it("allows differences within an explicit channel tolerance only", () => {
    const expected = solid(2, 2, [100, 100, 100, 255]);
    const actual = solid(2, 2, [102, 100, 100, 255]);
    expect(compareImages(expected, actual, { channelTolerance: 2 }).differing).toBe(0);
    expect(compareImages(expected, actual, { channelTolerance: 1 }).differing).toBe(4);
  });

  it("rejects a size change", () => {
    expect(() => compareImages(solid(2, 2, [0, 0, 0, 255]), solid(2, 3, [0, 0, 0, 255]))).toThrow(
      "size changed from 2x2 to 2x3",
    );
  });

  it("refuses PNG formats it cannot read rather than misreading them", () => {
    const png = encodePng(solid(1, 1, [0, 0, 0, 255]));
    png[24] = 16; // IHDR bit depth
    expect(() => decodePng(png)).toThrow(/unsupported PNG: bit depth 16/);
  });
});
