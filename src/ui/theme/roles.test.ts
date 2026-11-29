import { paletteFor, type ThemeVariant } from "@melonsmasher/noli-presentation/themes";

import { contrastRatio, parseColor, requireColor, withContrast } from "./color";
import {
  TEXT_CONTRAST,
  TEXT_ROLES,
  TEXT_SURFACES,
  mobileColorsFor,
  roleContrast,
  type MobileColors,
} from "./roles";
import { BUNDLED_THEME } from "./ThemeProvider";

/** Every bundled theme (Evergruv is the only one). */
const BUNDLED_VARIANTS = [BUNDLED_THEME].flatMap((theme) =>
  theme.variants.map((variant) => [`${theme.name} / ${variant.label}`, variant] as const),
);

/** Text on a soft status fill: the fill composited over each surface. */
function softFills(colors: MobileColors, soft: string): string[] {
  const fill = requireColor(soft, "soft");
  return TEXT_SURFACES.map((surface) => {
    const base = requireColor(colors[surface], surface);
    const t = fill.a;
    const c = {
      r: base.r + (fill.r - base.r) * t,
      g: base.g + (fill.g - base.g) * t,
      b: base.b + (fill.b - base.b) * t,
    };
    return `rgb(${c.r}, ${c.g}, ${c.b})`;
  });
}

describe("mobile colour roles", () => {
  it("bundles Evergruv light and dark", () => {
    expect(BUNDLED_VARIANTS.map(([, v]) => v.appearance).sort()).toEqual(["dark", "light"]);
  });

  describe.each(BUNDLED_VARIANTS)("%s", (_name, variant) => {
    const colors = mobileColorsFor(variant);

    it.each(TEXT_ROLES.flatMap((role) => TEXT_SURFACES.map((surface) => [role, surface])))(
      "%s is readable on %s",
      (role, surface) => {
        expect(roleContrast(colors[role], colors[surface])).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      },
    );

    it.each([
      ["okText", "okSoft"],
      ["warnText", "warnSoft"],
      ["badText", "badSoft"],
      ["infoText", "infoSoft"],
      ["mergedText", "mergedSoft"],
      ["accentText", "accentSoft"],
    ] as const)("%s is readable on %s over every surface", (role, soft) => {
      for (const fill of softFills(colors, colors[soft])) {
        expect(roleContrast(colors[role], fill)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
    });

    it("keeps the label on an accent button readable", () => {
      expect(roleContrast(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    });

    it("maps surfaces from the palette per the token table", () => {
      const palette = paletteFor(variant);
      expect(colors.screen).toBe(palette["--bg"]);
      expect(colors.groupedSection).toBe(
        variant.appearance === "dark" ? palette["--panel-raised"] : palette["--panel"],
      );
      expect(colors.border).toBe(palette["--border"]);
      expect(colors.accent).toBe(palette["--accent"]);
    });

    it("orders dark surfaces screen < card < groupedSection by lightness", () => {
      if (variant.appearance !== "dark") return;
      const lum = (c: string) => contrastRatio(requireColor(c, c), { r: 0, g: 0, b: 0, a: 1 });
      expect(lum(colors.screen)).toBeLessThan(lum(colors.card));
      expect(lum(colors.card)).toBeLessThan(lum(colors.groupedSection));
    });
  });

  it("moves Evergruv light's palette --text-2 and --muted, which fail 4.5:1, toward --text", () => {
    const light = BUNDLED_VARIANTS.find(([, v]) => v.appearance === "light")![1];
    const palette = paletteFor(light);
    const colors = mobileColorsFor(light);
    // The desktop palette only guarantees --text; these are the failing inputs.
    expect(roleContrast(palette["--text-2"]!, palette["--bg"]!)).toBeLessThan(TEXT_CONTRAST);
    expect(roleContrast(palette["--muted"]!, palette["--bg"]!)).toBeLessThan(TEXT_CONTRAST);
    expect(colors.text2).not.toBe(palette["--text-2"]);
    expect(colors.muted).not.toBe(palette["--muted"]);
    // Adjusted toward --text, so still lighter than it (secondary, not primary).
    const text = requireColor(colors.text, "text");
    const bg = requireColor(colors.screen, "bg");
    expect(contrastRatio(requireColor(colors.text2, "text2"), bg)).toBeLessThan(
      contrastRatio(text, bg),
    );
  });

  it("repairs a runtime theme whose foreground is unreadable on its own sidebar", () => {
    // An Open VSX theme unknown at build time: grey text, a sidebar close to it.
    const variant: ThemeVariant = {
      label: "Murky",
      appearance: "dark",
      colors: {
        "editor.background": "#202020",
        "editor.foreground": "#9a9a9a",
        "sideBar.background": "#5a5a5a",
        focusBorder: "#3a3aff",
      },
    };
    const colors = mobileColorsFor(variant);
    for (const role of TEXT_ROLES) {
      for (const surface of TEXT_SURFACES) {
        expect(roleContrast(colors[role], colors[surface])).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
    }
    expect(roleContrast(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });
});

describe("withContrast", () => {
  const white = parseColor("#ffffff")!;
  const black = parseColor("#000000")!;

  it("returns a colour that already passes unchanged", () => {
    expect(withContrast(black, [white], black)).toEqual(black);
  });

  it("stops at the first step that passes rather than jumping to the target", () => {
    const grey = parseColor("#aaaaaa")!;
    const result = withContrast(grey, [white], black);
    const ratio = contrastRatio(result, white);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(ratio).toBeLessThan(4.7);
  });

  it("falls back to black or white when the preferred colour also fails", () => {
    const midGrey = parseColor("#777777")!;
    const nearWhite = parseColor("#eeeeee")!;
    const result = withContrast(midGrey, [white], nearWhite);
    expect(contrastRatio(result, white)).toBeGreaterThanOrEqual(4.5);
  });

  it("flattens a translucent colour over the first surface", () => {
    const translucent = parseColor("rgba(0, 0, 0, 0.9)")!;
    expect(withContrast(translucent, [white], black).a).toBe(1);
  });
});
