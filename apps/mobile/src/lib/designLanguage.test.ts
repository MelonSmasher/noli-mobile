import { describe, expect, it } from "vite-plus/test";

import { MIN_BASE_FONT_SIZE, resolveTextScaleVariables } from "./appearancePreferences";
import { cn } from "./cn";
import { CHROME_TEXT_MIN_SIZE, chromeTextFloor } from "./typography";

const CHROME_VARIABLES = [
  "--text-chrome-xs",
  "--text-chrome-sm",
  "--text-chrome",
  "--text-chrome-lg",
] as const;

describe("chrome text", () => {
  it("never asks for less than 10 at the smallest text size", () => {
    const variables = resolveTextScaleVariables(MIN_BASE_FONT_SIZE);
    for (const name of CHROME_VARIABLES) {
      expect(variables[name], name).toBeGreaterThanOrEqual(CHROME_TEXT_MIN_SIZE);
      expect(variables[`${name}--line-height`], name).toBeGreaterThanOrEqual(variables[name]!);
    }
  });

  it("still renders at 10 when the OS scales text down", () => {
    for (const fontScale of [0.8, 0.85, 0.94]) {
      const variables = resolveTextScaleVariables(MIN_BASE_FONT_SIZE, fontScale);
      for (const name of CHROME_VARIABLES) {
        expect(variables[name]! * fontScale, `${name} at ${fontScale}`).toBeGreaterThanOrEqual(
          CHROME_TEXT_MIN_SIZE,
        );
      }
    }
    expect(chromeTextFloor(1.3)).toBe(CHROME_TEXT_MIN_SIZE);
  });

  it("keeps a chrome size beside a text colour, and replaces another size", () => {
    expect(cn("text-chrome", "text-primary-foreground").split(" ")).toEqual([
      "text-chrome",
      "text-primary-foreground",
    ]);
    expect(cn("text-sm font-noli-medium", "text-chrome-sm font-chrome-medium")).toBe(
      "text-chrome-sm font-chrome-medium",
    );
  });
});
