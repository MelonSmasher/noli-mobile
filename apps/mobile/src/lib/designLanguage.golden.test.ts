import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { BUILT_IN_THEME_IDS, BUILT_IN_THEMES } from "@noli/shared/themePalettes";

import desktopInstruments from "./__fixtures__/desktop-instruments.json";
import { FOCUS_MARK, GLASS_OPACITY_FLOOR, KEYCAP_LIP, NOLI_RADIUS } from "./designLanguage";
import {
  FLOATING_SHADOW,
  INSTRUMENT_GLOW_DEFAULT,
  INSTRUMENT_UNLIT_ALPHA,
  getMobileThemeColors,
  getMobileThemeVariables,
  isDarkThemeColor,
  themeColorContrastRatio,
  themeColorToNativeColor,
  themeColorWithAlpha,
  type MobileThemeAppearance,
} from "./mobileTheme";

/**
 * The desktop's own stylesheet and constants, read from the pinned noli submodule. When a submodule
 * bump changes Noli's look, this fails until the app follows. It is never edited to pass.
 */
const read = (path: string) => NodeFS.readFileSync(new URL(path, import.meta.url), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const webCss = strip(read("../../../../noli/apps/web/src/index.css"));
const webGlassFloor = read("../../../../noli/apps/web/src/glassOpacity.ts");
const appCss = strip(read("../../global.css"));
const APPEARANCES = ["light", "dark"] as const satisfies ReadonlyArray<MobileThemeAppearance>;

/** Body of the first `{ … }` block whose header starts with `header`, braces balanced. */
function block(source: string, header: string): string {
  const start = source.indexOf(header);
  expect(start, header).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let at = open; at < source.length; at++) {
    if (source[at] === "{") depth++;
    if (source[at] === "}" && --depth === 0) return source.slice(open + 1, at);
  }
  throw new Error(`unclosed ${header}`);
}

/** The value of a declaration in `body`, outside any nested block. */
function declaration(body: string, name: string): string {
  let flat = "";
  let depth = 0;
  for (const char of body) {
    if (char === "{") depth++;
    if (depth === 0) flat += char;
    if (char === "}") depth--;
  }
  const match = new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`).exec(flat);
  expect(match, name).not.toBeNull();
  return match![1]!.replace(/\s+/g, " ").trim();
}

/** The value of a token declared exactly once anywhere in `source`. */
function token(source: string, name: string): string {
  const matches = [...source.matchAll(new RegExp(`(?:^|[;{\\s])${name}:\\s*([^;]+);`, "g"))];
  expect(matches.length, name).toBe(1);
  return matches[0]![1]!.replace(/\s+/g, " ").trim();
}

const px = (value: string) => {
  const match = /^([\d.]+)px$/.exec(value);
  expect(match, value).not.toBeNull();
  return Number(match![1]);
};

/** A fraction as the desktop writes it, a whole percent. */
const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

const RADIUS_NAMES = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"] as const;

describe("edges against the desktop", () => {
  it("uses the desktop's fixed radius scale, step for step", () => {
    for (const name of RADIUS_NAMES) {
      expect(token(appCss, `--radius-${name}`), name).toBe(token(webCss, `--radius-${name}`));
    }
  });

  it("keeps 2px controls, 3px cards and 4px floating surfaces", () => {
    expect(px(token(webCss, "--radius-md"))).toBe(NOLI_RADIUS.control);
    expect(px(token(webCss, "--radius-xl"))).toBe(NOLI_RADIUS.card);
    expect(px(token(webCss, "--radius-2xl"))).toBe(NOLI_RADIUS.floating);
  });

  it("draws a keycap's lip as the desktop does", () => {
    expect(token(webCss, "--inset-shadow-keycap")).toBe(
      `0 -${KEYCAP_LIP.height}px rgb(0 0 0 / ${percent(KEYCAP_LIP.shadeAlpha)})`,
    );
  });

  it("marks focus with the desktop's dotted rectangle", () => {
    expect(webCss).toContain(
      `outline: ${FOCUS_MARK.width}px ${FOCUS_MARK.style} var(--focus-mark-color, var(--instrument-focus)) !important;`,
    );
  });

  it("keeps the desktop's glass floor", () => {
    expect(webGlassFloor).toContain(
      `export const GLASS_OPACITY_FLOOR = ${GLASS_OPACITY_FLOOR * 100};`,
    );
  });
});

describe("instruments against the desktop", () => {
  const standard = block(webCss, ":root {\n  --instrument-lit:");
  const themed = block(
    webCss,
    'html[data-theme-id]:not([data-theme-id=""]) {\n  --instrument-lit:',
  );
  const standardDark = block(standard, "@variant dark {");
  const themedDark = block(themed, "@variant dark {");

  it("reads a theme's accent, inks and roles the way the desktop does", () => {
    expect(declaration(themed, "--instrument-lit")).toBe("var(--app-theme-accent)");
    expect(declaration(themed, "--instrument-lit-ink")).toBe(
      "var(--app-theme-instrument-lit-ink, var(--app-theme-accent))",
    );
    expect(declaration(themed, "--instrument-lit-foreground")).toBe(
      "var( --app-theme-instrument-lit-foreground, var(--app-theme-accent-foreground) )",
    );
    expect(declaration(themed, "--instrument-focus")).toBe(
      "var(--app-theme-instrument-focus, var(--app-theme-focus))",
    );
    expect(declaration(themed, "--instrument-dim")).toBe("var(--app-theme-text-muted)");
    expect(declaration(standard, "--instrument-warn")).toBe("var(--warning)");
    expect(declaration(standard, "--instrument-hot")).toBe("var(--error)");
  });

  it("dims unlit dots to the desktop's share of the text colour", () => {
    expect(declaration(themed, "--instrument-unlit")).toBe(
      `color-mix(in srgb, var(--app-theme-text) ${percent(INSTRUMENT_UNLIT_ALPHA.light)}, transparent)`,
    );
    expect(declaration(themedDark, "--instrument-unlit")).toBe(
      `color-mix(in srgb, var(--app-theme-text) ${percent(INSTRUMENT_UNLIT_ALPHA.dark)}, transparent)`,
    );
  });

  it("glows only in dark unless a theme says otherwise", () => {
    expect(declaration(standard, "--glow")).toBe(
      `var(--app-theme-signal-glow, ${INSTRUMENT_GLOW_DEFAULT.light})`,
    );
    expect(declaration(standardDark, "--glow")).toBe(
      `var(--app-theme-signal-glow, ${INSTRUMENT_GLOW_DEFAULT.dark})`,
    );
  });

  it("casts the desktop's hard floating shadow", () => {
    const { offset, light, dark } = FLOATING_SHADOW;
    expect(declaration(standard, "--shadow-floating")).toBe(
      `${offset}px ${offset}px 0 color-mix(in srgb, var(--foreground) ${percent(light.foregroundAlpha)}, transparent), ${light.soft.replace("rgba(0, 0, 0, 0.06)", "rgb(0 0 0 / 6%)")}`,
    );
    expect(declaration(standardDark, "--shadow-floating")).toBe(
      `${offset}px ${offset}px 0 rgb(0 0 0 / ${percent(dark.blackAlpha)})`,
    );
  });
});

describe("instrument tokens in every built-in theme", () => {
  it("was taken from the desktop solver the submodule pins", () => {
    // A bump that changes the solver must refresh the fixture, as its source explains.
    const solver = read("../../../../noli/apps/web/src/themePalette.ts");
    expect(NodeCrypto.createHash("sha256").update(solver).digest("hex")).toBe(
      desktopInstruments.solverSha256,
    );
  });

  it("has the desktop's inks for every built-in theme and appearance", () => {
    expect(Object.keys(desktopInstruments.themes).sort()).toEqual(
      BUILT_IN_THEME_IDS.flatMap((id) => APPEARANCES.map((mode) => `${id} ${mode}`)).sort(),
    );
  });

  const cases = BUILT_IN_THEME_IDS.flatMap((themeId) =>
    APPEARANCES.map((appearance) => [`${themeId} ${appearance}`, themeId, appearance] as const),
  );

  it.each(cases)("%s lights the accent and reads it at the desktop's contrast", (_, id, mode) => {
    const colors = getMobileThemeColors(id, mode);
    const variables = getMobileThemeVariables(id, mode);
    const native = (role: keyof typeof colors) => themeColorToNativeColor(colors[role]);
    expect(variables["--color-instrument-lit"]).toBe(native("accent"));
    expect(variables["--color-instrument-warn"]).toBe(native("warning"));
    expect(variables["--color-instrument-hot"]).toBe(native("error"));
    expect(variables["--color-instrument-dim"]).toBe(native("textMuted"));
    expect(variables["--color-instrument-unlit"]).toBe(
      themeColorWithAlpha(native("text"), INSTRUMENT_UNLIT_ALPHA[mode]),
    );
    // The desktop's own inks for this theme (its themeSignalVariables), byte for byte.
    const desktop =
      desktopInstruments.themes[`${id} ${mode}` as keyof typeof desktopInstruments.themes];
    expect(variables["--color-instrument-lit-ink"]).toBe(desktop.litInk);
    expect(variables["--color-instrument-focus"]).toBe(desktop.focus);
    expect(variables["--color-instrument-lit-foreground"]).toBe(
      themeColorToNativeColor(desktop.litForeground),
    );
    // Lit labels also sit on the sidebar when it has the canvas's polarity, as on the desktop.
    const litSurfaces =
      isDarkThemeColor(native("sidebar")) === isDarkThemeColor(native("canvas"))
        ? [native("canvas"), native("surface"), native("sidebar")]
        : [native("canvas"), native("surface")];
    for (const surface of litSurfaces) {
      expect(
        themeColorContrastRatio(variables["--color-instrument-lit-ink"], surface),
      ).toBeGreaterThanOrEqual(4.5);
    }
    for (const surface of [native("canvas"), native("surface")]) {
      expect(
        themeColorContrastRatio(variables["--color-instrument-focus"], surface),
      ).toBeGreaterThanOrEqual(3);
    }
    // Inverse video: text on a lit fill reads.
    expect(
      themeColorContrastRatio(
        variables["--color-instrument-lit-foreground"],
        variables["--color-instrument-lit"],
      ),
    ).toBeGreaterThanOrEqual(4.5);
    const { offset, light, dark } = FLOATING_SHADOW;
    expect(variables["--shadow-floating"]).toBe(
      mode === "dark"
        ? `${offset}px ${offset}px 0 rgba(0, 0, 0, ${dark.blackAlpha})`
        : `${offset}px ${offset}px 0 ${themeColorWithAlpha(native("text"), light.foregroundAlpha)}, ${light.soft}`,
    );
    const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === id)!;
    expect(variables["--glow"]).toBe(
      String(theme.signal?.[mode]?.glow ?? INSTRUMENT_GLOW_DEFAULT[mode]),
    );
  });
});
