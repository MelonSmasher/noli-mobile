import { paletteFor, terminalColorsFor } from "@melonsmasher/noli-presentation/themes";

import {
  ANSI_NAMES,
  BUNDLED_THEME,
  PALETTE_KEYS,
  TEXT_CONTRAST,
  TEXT_ROLES,
  TEXT_SURFACES,
  mobileColorsFor,
  roleContrast,
  toRecord,
  validRecord,
} from "../ui/theme";
import golden from "./__fixtures__/desktop-palettes.json";
import { CATPPUCCIN_THEME, DRACULA_THEME, EDGE_CASES_THEME } from "./__fixtures__/themes";

/**
 * desktop-palettes.json is the desktop's own paletteFor output (noli staging,
 * packages/presentation/src/themes/palette.ts, commit in its `source`) for
 * Evergruv and the test themes: Dracula 2.25.1 and Catppuccin 3.19.0 as
 * installed from open-vsx.org, and a synthetic theme of derivation edge cases.
 * It is never regenerated to make these tests pass.
 */
const INSTALLED = [DRACULA_THEME, CATPPUCCIN_THEME, EDGE_CASES_THEME];
const ALL = [BUNDLED_THEME, ...INSTALLED];
const palettes: Record<string, Record<string, string>> = golden.palettes;

describe("palette golden against the desktop", () => {
  it("covers Evergruv light and dark and every test theme variant", () => {
    expect(Object.keys(palettes).sort()).toEqual(
      ALL.flatMap((t) => t.variants.map((v) => `${t.id} / ${v.label}`)).sort(),
    );
  });

  it.each(ALL.flatMap((t) => t.variants.map((v) => [`${t.id} / ${v.label}`, v] as const)))(
    "%s matches the desktop byte for byte",
    (key, variant) => {
      expect(paletteFor(variant)).toEqual(palettes[key]);
    },
  );

  it.each(INSTALLED.map((t) => [t.id, t] as const))(
    "%s gives the same palette and terminal colours from its stored record",
    (_id, theme) => {
      const record = toRecord(theme);
      expect(validRecord(record)).toBe(true);
      record.variants.forEach((variant, index) => {
        const original = theme.variants[index]!;
        expect(paletteFor(variant)).toEqual(palettes[`${theme.id} / ${original.label}`]);
        expect(variant.terminal).toEqual(terminalColorsFor(original));
        expect(Object.keys(variant.colors).every((k) => PALETTE_KEYS.includes(k as never))).toBe(
          true,
        );
      });
    },
  );

  it("keeps Dracula's own terminal colours in its record and leaves absent ones undefined", () => {
    const [record] = toRecord(DRACULA_THEME).variants;
    expect(Object.keys(record!.terminal).sort()).toEqual(
      [...ANSI_NAMES, "background", "foreground"].sort(),
    );
    expect(record!.terminal).toMatchObject({ background: "#282A36", red: "#FF5555" });
    expect("cursor" in record!.terminal).toBe(false);
    expect("selectionBackground" in record!.terminal).toBe(false);
  });
});

describe("mobile contrast adjustment on installed themes", () => {
  it.each(INSTALLED.flatMap((t) => t.variants.map((v) => [`${t.id} / ${v.label}`, v] as const)))(
    "%s: every text role reaches 4.5:1 on every surface",
    (_key, variant) => {
      const colors = mobileColorsFor(variant);
      for (const role of TEXT_ROLES) {
        for (const surface of TEXT_SURFACES) {
          expect(roleContrast(colors[role], colors[surface])).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        }
      }
      expect(roleContrast(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    },
  );

  it("adjusts after paletteFor without changing the shared output", () => {
    // The edge theme's pale foreground fails on its canvas; the desktop palette
    // falls back to the default text colour and the mobile roles keep it.
    const [pale] = EDGE_CASES_THEME.variants;
    const palette = paletteFor(pale!);
    expect(palette["--text"]).toBe(palettes[`noli-test.edge-cases / ${pale!.label}`]!["--text"]);
    expect(mobileColorsFor(pale!).text).toBe(palette["--text"]);
  });
});
