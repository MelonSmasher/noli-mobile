import { describe, expect, it } from "vite-plus/test";
import { BUILT_IN_THEME_IDS } from "@noli/shared/themePalettes";

import { MIN_BASE_FONT_SIZE, resolveTextScaleVariables } from "./appearancePreferences";
import { cn } from "./cn";
import { getMobileThemeVariables } from "./mobileTheme";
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

describe("surfaces", () => {
  // Noli's surfaces are opaque: nothing the app draws lets the content show through.
  const SURFACES = [
    "--color-sheet",
    "--color-sheet-solid",
    "--color-card-translucent",
    "--color-composer-panel",
    "--color-composer-surface",
    "--color-glass-surface",
    "--color-glass-fallback",
    "--color-header",
  ] as const;

  it.each(
    BUILT_IN_THEME_IDS.flatMap((id) =>
      (["light", "dark"] as const).map((mode) => [id, mode] as const),
    ),
  )("%s %s draws every surface opaque", (id, mode) => {
    const variables = getMobileThemeVariables(id, mode);
    for (const name of SURFACES) {
      expect(variables[name], name).toMatch(/^#[\da-f]{6}$/i);
    }
  });
});
