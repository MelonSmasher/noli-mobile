import { describe, expect, it } from "vite-plus/test";

import { getMobileTerminalTheme } from "../../../terminal/terminalTheme";
import {
  getMobileThemeColors,
  getMobileThemeVariables,
  resolveMobileThemeIds,
} from "../../../../lib/mobileTheme";
import {
  installProblem,
  installThemePatch,
  modeForPickedVariant,
  removeThemePatch,
  sanitizeThemePreferences,
} from "./selection";
import {
  capacityProblem,
  installedVariantId,
  MAX_INSTALLED_THEMES,
  MAX_THEMES_BYTES,
  parseInstalledThemes,
  readInstalledThemes,
  serializeInstalledThemes,
  validTheme,
  type InstalledTheme,
} from "./store";
import { installedPalette } from "./theme-colors";
import { CATPPUCCIN, DRACULA } from "./themes.test-support";

/** Any shape a corrupted or hand-edited preference can hold. */
type Json = Record<string, any>;

function corrupt(edit: (theme: Json) => void): unknown {
  const copy = JSON.parse(JSON.stringify(DRACULA));
  edit(copy);
  return copy;
}

const CORRUPTIONS: [string, (theme: Json) => void][] = [
  ["no id", (t) => delete t.id],
  ["an id with a slash", (t) => void (t.id = "acme/x.night")],
  ["no variants", (t) => void (t.variants = [])],
  ["a numeric version", (t) => void (t.version = 2)],
  ["a closed licence", (t) => void (t.license = "GPL-3.0")],
  ["an unknown appearance", (t) => void (t.variants[0].appearance = "dim")],
  ["a duplicate label", (t) => void (t.variants[1].label = t.variants[0].label)],
  ["an empty label", (t) => void (t.variants[0].label = "")],
  ["a non-colour value", (t) => void (t.variants[0].colors.focusBorder = "red")],
  ["no editor background", (t) => delete t.variants[0].colors["editor.background"]],
  [
    "41 variants",
    (t) =>
      void (t.variants = Array.from({ length: 41 }, (_, i) => ({
        ...t.variants[0],
        label: `v${i}`,
      }))),
  ],
];

const saved = (...themes: unknown[]) => JSON.stringify({ format: 1, themes });
const DRACULA_ID = installedVariantId(DRACULA.id, "Dracula Theme");
const SOFT_ID = installedVariantId(DRACULA.id, "Dracula Theme Soft");
const LATTE_ID = installedVariantId(CATPPUCCIN.id, "Catppuccin Latte");
const MOCHA_ID = installedVariantId(CATPPUCCIN.id, "Catppuccin Mocha");

describe("installed theme records", () => {
  it("accepts a theme as installed", () => {
    expect(validTheme(DRACULA)).toBe(true);
    expect(validTheme(CATPPUCCIN)).toBe(true);
  });

  it.each(CORRUPTIONS)("rejects a theme with %s", (_why, edit) => {
    expect(validTheme(corrupt(edit))).toBe(false);
  });

  it("round-trips installed themes and names each variant", () => {
    const installed = parseInstalledThemes(serializeInstalledThemes([DRACULA, CATPPUCCIN]));
    expect(installed.themes).toEqual([DRACULA, CATPPUCCIN]);
    expect(installed.dropped).toBe(0);
    expect([...installed.variants.keys()]).toContain(SOFT_ID);
    expect(installed.appearanceOf(LATTE_ID)).toBe("light");
    expect(installed.paletteOf(DRACULA_ID)).toEqual(installedPalette(DRACULA.variants[0]!));
    expect(installed.appearanceOf(installedVariantId(DRACULA.id, "Missing"))).toBeNull();
  });

  it("keeps a theme with a colour key this version does not read", () => {
    const theme = JSON.parse(JSON.stringify(DRACULA));
    theme.variants[0].colors["editor.lineHighlightBackground"] = "#000000";
    expect(validTheme(theme)).toBe(true);
  });

  it("drops invalid and repeated themes and keeps the valid ones", () => {
    const other = { ...DRACULA, id: "acme.other", name: "Other" };
    const installed = parseInstalledThemes(
      saved(
        corrupt((t) => delete t.id),
        DRACULA,
        { ...DRACULA, id: DRACULA.id.toUpperCase() },
        other,
      ),
    );
    expect(installed.themes.map((t) => t.id)).toEqual([DRACULA.id, "acme.other"]);
    expect(installed.dropped).toBe(2);
  });

  it(`keeps at most ${MAX_INSTALLED_THEMES} themes`, () => {
    const many = Array.from({ length: MAX_INSTALLED_THEMES + 2 }, (_, i) => ({
      ...DRACULA,
      id: `acme.copy-${i}`,
    }));
    const installed = parseInstalledThemes(saved(...many));
    expect(installed.themes).toHaveLength(MAX_INSTALLED_THEMES);
    expect(installed.dropped).toBe(2);
  });

  it.each([
    ["unparseable JSON", "{not json"],
    ["another format", JSON.stringify({ format: 2, themes: [DRACULA] })],
    ["a bare array", "[]"],
  ])("reads %s as no themes", (_why, text) => {
    expect(parseInstalledThemes(text)).toMatchObject({ themes: [], dropped: 1 });
  });

  it("parses the same text once", () => {
    const text = serializeInstalledThemes([DRACULA]);
    expect(readInstalledThemes(text)).toBe(readInstalledThemes(text));
    expect(readInstalledThemes(undefined).themes).toEqual([]);
  });
});

/** Dracula with its name padded so the saved text of `themes` takes exactly `bytes`. */
function paddedTo(bytes: number, themes: readonly InstalledTheme[] = []): InstalledTheme[] {
  const filler = { ...DRACULA, id: "acme.filler", name: "" };
  const base = new TextEncoder().encode(serializeInstalledThemes([...themes, filler])).byteLength;
  return [...themes, { ...filler, name: "x".repeat(bytes - base) }];
}

describe("theme storage capacity", () => {
  it(`fits up to ${MAX_INSTALLED_THEMES} themes and refuses one more`, () => {
    const copies = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ ...DRACULA, id: `acme.copy-${i}` }));
    expect(capacityProblem(copies(MAX_INSTALLED_THEMES))).toBeNull();
    expect(capacityProblem(copies(MAX_INSTALLED_THEMES + 1))).toBe("too-many");
  });

  it(`fits saved text of exactly ${MAX_THEMES_BYTES / 1024} KiB and refuses a byte more`, () => {
    expect(capacityProblem(paddedTo(MAX_THEMES_BYTES))).toBeNull();
    expect(capacityProblem(paddedTo(MAX_THEMES_BYTES + 1))).toBe("too-large");
  });

  it("counts UTF-8 bytes, not characters", () => {
    const [filler] = paddedTo(MAX_THEMES_BYTES - 2);
    // One "é" is two bytes in one character: still at the cap, then one over.
    expect(capacityProblem([{ ...filler!, name: `${filler!.name}é` }])).toBeNull();
    expect(capacityProblem([{ ...filler!, name: `${filler!.name}éé` }])).toBe("too-large");
  });

  it("checks the theme being installed against what is already installed", () => {
    const [style] = DRACULA.variants;
    const big = (i: number): InstalledTheme => ({
      ...DRACULA,
      id: `acme.big-${i}`,
      variants: Array.from({ length: 40 }, (_, v) => ({ ...style!, label: `Style ${v}` })),
    });
    const themes: InstalledTheme[] = [];
    while (capacityProblem([...themes, big(themes.length)]) === null)
      themes.push(big(themes.length));
    const full = { themes: serializeInstalledThemes(themes) };
    expect(installProblem(full, big(themes.length))).toBe("too-large");
    expect(installThemePatch(full, big(themes.length))).toEqual({});
    // An update replaces the installed copy, so it still fits.
    expect(installProblem(full, { ...big(0), version: "2.0.0" })).toBeNull();
    expect(installProblem({}, DRACULA)).toBeNull();
  });
});

describe("installing and removing", () => {
  it("installs a theme and leaves the theme in use alone", () => {
    const patch = installThemePatch({ lightThemeId: "grove" }, DRACULA);
    expect(parseInstalledThemes(patch.themes).themes).toEqual([DRACULA]);
    expect(patch.lightThemeId).toBeUndefined();
  });

  it("updates an installed theme in place, keeping the variants it still has", () => {
    const current = {
      themes: serializeInstalledThemes([DRACULA, CATPPUCCIN]),
      themeId: SOFT_ID,
      darkThemeId: SOFT_ID,
      lightThemeId: LATTE_ID,
    };
    const kept = installThemePatch(current, { ...DRACULA, version: "2.26.0" });
    expect(parseInstalledThemes(kept.themes).themes.map((t) => [t.id, t.version])).toEqual([
      [DRACULA.id, "2.26.0"],
      [CATPPUCCIN.id, CATPPUCCIN.version],
    ]);
    expect(kept).not.toHaveProperty("darkThemeId");
    const renamed = installThemePatch(current, {
      ...DRACULA,
      variants: DRACULA.variants.filter((v) => v.label === "Dracula Theme"),
    });
    expect(renamed).toMatchObject({ themeId: "evergruv", darkThemeId: "evergruv" });
    expect(renamed).not.toHaveProperty("lightThemeId");
  });

  it("moves a variant an update turned light to the light slot, unless another theme is chosen there", () => {
    const turnedLight = {
      ...DRACULA,
      version: "2.26.0",
      variants: DRACULA.variants.map((v) =>
        v.label === "Dracula Theme Soft" ? { ...v, appearance: "light" as const } : v,
      ),
    };
    const current = { themes: serializeInstalledThemes([DRACULA]), darkThemeId: SOFT_ID };
    expect(installThemePatch(current, turnedLight)).toMatchObject({
      darkThemeId: "evergruv",
      lightThemeId: SOFT_ID,
    });
    const chosen = installThemePatch({ ...current, lightThemeId: "grove" }, turnedLight);
    expect(chosen).toMatchObject({ darkThemeId: "evergruv" });
    expect(chosen).not.toHaveProperty("lightThemeId");
  });

  it("swaps two variants an update swapped between light and dark", () => {
    const swapped = {
      ...CATPPUCCIN,
      version: "2.0.0",
      variants: CATPPUCCIN.variants.map((v) =>
        v.label === "Catppuccin Latte"
          ? { ...v, appearance: "dark" as const }
          : v.label === "Catppuccin Mocha"
            ? { ...v, appearance: "light" as const }
            : v,
      ),
    };
    const current = {
      themes: serializeInstalledThemes([CATPPUCCIN]),
      lightThemeId: LATTE_ID,
      darkThemeId: MOCHA_ID,
    };
    expect(installThemePatch(current, swapped)).toMatchObject({
      lightThemeId: MOCHA_ID,
      darkThemeId: LATTE_ID,
    });
  });

  it("keeps a choice the empty slot inherits from themeId, and fills one on the default", () => {
    const turnedDark = {
      ...CATPPUCCIN,
      version: "2.0.0",
      variants: CATPPUCCIN.variants.map((v) =>
        v.label === "Catppuccin Latte" ? { ...v, appearance: "dark" as const } : v,
      ),
    };
    const current = { themes: serializeInstalledThemes([CATPPUCCIN]), lightThemeId: LATTE_ID };
    const inherited = installThemePatch({ ...current, themeId: "grove" }, turnedDark);
    expect(inherited).toMatchObject({ lightThemeId: "evergruv" });
    expect(inherited).not.toHaveProperty("darkThemeId");
    expect(installThemePatch({ ...current, darkThemeId: "evergruv" }, turnedDark)).toMatchObject({
      lightThemeId: "evergruv",
      darkThemeId: LATTE_ID,
    });
    // Another installed variant chosen there stands.
    const kept = installThemePatch({ ...current, darkThemeId: MOCHA_ID }, turnedDark);
    expect(kept).toMatchObject({ lightThemeId: "evergruv" });
    expect(kept).not.toHaveProperty("darkThemeId");
  });

  it("moves a variant an appearance shows through themeId when an update flips it", () => {
    const turnedDark = {
      ...CATPPUCCIN,
      version: "2.0.0",
      variants: CATPPUCCIN.variants.map((v) =>
        v.label === "Catppuccin Latte" ? { ...v, appearance: "dark" as const } : v,
      ),
    };
    const current = {
      themes: serializeInstalledThemes([CATPPUCCIN]),
      themeId: LATTE_ID,
      darkThemeId: "evergruv" as const,
    };
    expect(installThemePatch(current, turnedDark)).toMatchObject({
      lightThemeId: "evergruv",
      darkThemeId: LATTE_ID,
    });
  });

  it("leaves a variant an appearance never showed where it is when an update changes nothing", () => {
    const current = {
      themes: serializeInstalledThemes([CATPPUCCIN]),
      themeId: LATTE_ID,
      lightThemeId: "evergruv" as const,
    };
    const patch = installThemePatch(current, { ...CATPPUCCIN, version: "2.0.0" });
    expect(patch).not.toHaveProperty("lightThemeId");
    // Nor does an unrelated install move a dark themeId over an explicit dark choice.
    const unrelated = installThemePatch(
      {
        themes: serializeInstalledThemes([CATPPUCCIN]),
        themeId: MOCHA_ID,
        darkThemeId: "evergruv",
      },
      DRACULA,
    );
    expect(unrelated).not.toHaveProperty("darkThemeId");
  });

  it("removes a theme, and the variants in use fall back to the default", () => {
    const current = {
      themes: serializeInstalledThemes([DRACULA, CATPPUCCIN]),
      darkThemeId: DRACULA_ID,
      lightThemeId: LATTE_ID,
    };
    const patch = removeThemePatch(current, DRACULA.id);
    expect(parseInstalledThemes(patch.themes).themes).toEqual([CATPPUCCIN]);
    expect(patch).toMatchObject({ darkThemeId: "evergruv" });
    expect(patch).not.toHaveProperty("lightThemeId");
    const last = removeThemePatch({ ...current, ...patch }, CATPPUCCIN.id);
    expect(last).toEqual({ themes: undefined, lightThemeId: "evergruv" });
  });
});

describe("saved theme preferences", () => {
  const themes = serializeInstalledThemes([DRACULA, CATPPUCCIN]);

  it("measures the saved themes in UTF-8 bytes, not characters", () => {
    // Under 256 Ki characters, over 256 KiB once encoded (three bytes per character).
    const themes = "\u20ac".repeat(100_000);
    expect(sanitizeThemePreferences({ themes }).themes).toBeUndefined();
  });

  it("keeps built-in ids and installed variants in slots of their appearance", () => {
    expect(
      sanitizeThemePreferences({
        themes,
        themeId: LATTE_ID,
        lightThemeId: LATTE_ID,
        darkThemeId: SOFT_ID,
      }),
    ).toEqual({ themes, themeId: LATTE_ID, lightThemeId: LATTE_ID, darkThemeId: SOFT_ID });
    expect(sanitizeThemePreferences({ lightThemeId: "ocean", darkThemeId: "evergruv" })).toEqual({
      lightThemeId: "ocean",
      darkThemeId: "evergruv",
    });
  });

  it("drops an installed id that is not installed, or in the other appearance's slot", () => {
    const sanitized = sanitizeThemePreferences({
      themes,
      themeId: installedVariantId("acme.gone", "Night") as never,
      lightThemeId: DRACULA_ID,
      darkThemeId: LATTE_ID,
    });
    expect(sanitized).toEqual({ themes });
  });

  it("drops themes past the size cap, and with them the ids they named", () => {
    const tooLong = `${themes}${" ".repeat(MAX_THEMES_BYTES)}`;
    expect(sanitizeThemePreferences({ themes: tooLong, darkThemeId: DRACULA_ID })).toEqual({});
    expect(sanitizeThemePreferences({ themes: 42 as never, themeId: "nope" as never })).toEqual({});
  });
});

describe("picking an installed variant", () => {
  it("switches to the variant's appearance when another is shown", () => {
    expect(modeForPickedVariant("system", "dark", "light")).toBe("light");
    expect(modeForPickedVariant("dark", "dark", "light")).toBe("light");
    expect(modeForPickedVariant("light", "light", "dark")).toBe("dark");
  });

  it("keeps the mode when the variant's appearance is already shown", () => {
    expect(modeForPickedVariant("system", "light", "light")).toBeNull();
    expect(modeForPickedVariant("dark", "dark", "dark")).toBeNull();
  });

  it("keeps Day and night's schedule: a light variant picked at night shows at sunrise", () => {
    expect(modeForPickedVariant("day-night", "dark", "light")).toBeNull();
    expect(modeForPickedVariant("day-night", "light", "dark")).toBeNull();
    expect(modeForPickedVariant("day-night", "light", "light")).toBeNull();
  });
});

describe("resolving installed theme ids", () => {
  const installed = readInstalledThemes(serializeInstalledThemes([DRACULA, CATPPUCCIN]));

  it("uses an installed variant while it is installed, and the default once it is not", () => {
    const preferences = { lightThemeId: LATTE_ID, darkThemeId: DRACULA_ID };
    expect(resolveMobileThemeIds(preferences, installed)).toEqual({
      light: LATTE_ID,
      dark: DRACULA_ID,
    });
    expect(resolveMobileThemeIds(preferences)).toEqual({ light: "evergruv", dark: "evergruv" });
    expect(resolveMobileThemeIds({ themeId: DRACULA_ID }, installed)).toEqual({
      light: "evergruv",
      dark: DRACULA_ID,
    });
  });

  it("draws an installed variant with its own colours", () => {
    const { colors, signal } = installedPalette(DRACULA.variants[0]!);
    expect(getMobileThemeColors(DRACULA_ID, "dark", installed)).toEqual(colors);
    const variables = getMobileThemeVariables(DRACULA_ID, "dark", installed);
    expect(variables["--color-screen"]).toBe(colors.canvas);
    expect(variables["--color-foreground"]).toBe(colors.text);
    expect(signal.ok).toBe("#50fa7b");
  });

  it("falls back to the default's colours for a variant that is not installed", () => {
    expect(getMobileThemeVariables(DRACULA_ID, "dark")).toEqual(
      getMobileThemeVariables("evergruv", "dark"),
    );
  });

  it("gives the terminal the theme's own ANSI colours", () => {
    const terminal = getMobileTerminalTheme(DRACULA_ID, "dark", installed);
    expect(terminal.background).toBe("#282a36");
    expect(terminal.palette[1]).toBe("#ff5555");
    expect(terminal.palette[2]).toBe("#50fa7b");
    expect(getMobileTerminalTheme("evergruv", "dark").palette[1]).toBe("#ff2e3f");
  });
});
