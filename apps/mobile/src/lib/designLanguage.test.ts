import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";

import { MIN_BASE_FONT_SIZE, resolveTextScaleVariables } from "./appearancePreferences";
import { cn } from "./cn";
import { CHROME_TEXT_MIN_SIZE, chromeTextFloor } from "./typography";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../../../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: "development" }),
}));

const CHROME_VARIABLES = ["--text-chrome-xs", "--text-chrome-sm", "--text-chrome"] as const;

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

/** The PostScript name (name ID 6) of a TrueType font, the name iOS resolves a family by. */
function postScriptName(path: string): string {
  const data = NodeFS.readFileSync(path);
  const tables = data.readUInt16BE(4);
  for (let index = 0; index < tables; index++) {
    const record = 12 + 16 * index;
    if (data.toString("latin1", record, record + 4) !== "name") continue;
    const table = data.readUInt32BE(record + 8);
    const count = data.readUInt16BE(table + 2);
    const strings = table + data.readUInt16BE(table + 4);
    for (let entry = 0; entry < count; entry++) {
      const at = table + 6 + 12 * entry;
      if (data.readUInt16BE(at) !== 3 || data.readUInt16BE(at + 6) !== 6) continue;
      const start = strings + data.readUInt16BE(at + 10);
      const bytes = data.subarray(start, start + data.readUInt16BE(at + 8));
      return bytes.swap16().toString("utf16le");
    }
  }
  throw new Error(`no PostScript name in ${path}`);
}

describe("bundled type", () => {
  it("registers every family the app asks for, under the name each face carries", async () => {
    const { CHROME_FONT_FAMILIES, MOBILE_FONT_FAMILIES } = await import("./fontFamilies");
    const config = (await import("../../app.config.ts")).default;
    const plugin = config.plugins?.find(
      (entry) => Array.isArray(entry) && entry[0] === "expo-font",
    ) as
      | [
          string,
          { ios: { fonts: string[] }; android: { fonts: Array<{ fontFamily: string }> } },
        ]
      | undefined;
    const families = [
      ...Object.values(MOBILE_FONT_FAMILIES.inter),
      ...Object.values(CHROME_FONT_FAMILIES),
    ];
    const android = plugin![1].android.fonts.map((font) => font.fontFamily);
    const require = NodeModule.createRequire(new URL("../../package.json", import.meta.url));
    const ios = plugin![1].ios.fonts.map((path) =>
      postScriptName(
        path.startsWith("./") ? new URL(`../../${path}`, import.meta.url).pathname : require.resolve(path),
      ),
    );
    for (const family of families) {
      expect(android, family).toContain(family);
      expect(ios, family).toContain(family);
    }

    const css = NodeFS.readFileSync(new URL("../../global.css", import.meta.url), "utf8");
    expect(css).toContain(`--font-sans: "${MOBILE_FONT_FAMILIES.inter.regular}";`);
    expect(css).toContain(`--font-medium: "${MOBILE_FONT_FAMILIES.inter.medium}";`);
    expect(css).toContain(`--noli-font-semibold: "${MOBILE_FONT_FAMILIES.inter.semibold}";`);
    expect(css).toContain(`--font-bold: "${MOBILE_FONT_FAMILIES.inter.bold}";`);
    expect(css).toContain(`--font-chrome: "${CHROME_FONT_FAMILIES.regular}";`);
    expect(css).toContain(`--noli-font-chrome-medium: "${CHROME_FONT_FAMILIES.medium}";`);
    expect(css).toContain(`--noli-font-chrome-bold: "${CHROME_FONT_FAMILIES.bold}";`);
  });
});
