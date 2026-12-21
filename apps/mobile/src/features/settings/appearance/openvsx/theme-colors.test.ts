import { NOLI_CODE_DARK_THEME_COLORS, THEME_COLOR_ROLES } from "@noli/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { createMobileThemeVariables, themeColorContrastRatio } from "../../../../lib/mobileTheme";
import { installedPalette } from "./theme-colors";
import { CATPPUCCIN, DRACULA, EDGE_CASES } from "./themes.test-support";

const VARIANTS = [DRACULA, CATPPUCCIN, EDGE_CASES].flatMap((theme) =>
  theme.variants.map((variant) => [`${theme.name} / ${variant.label}`, variant] as const),
);

const HEX = /^#[\da-f]{6}$/;

describe("an installed variant's colour roles", () => {
  it.each(VARIANTS)("%s sets all 61 roles to opaque colours", (_name, variant) => {
    const { colors } = installedPalette(variant);
    expect(THEME_COLOR_ROLES).toHaveLength(61);
    expect(Object.keys(colors).sort()).toEqual([...THEME_COLOR_ROLES].sort());
    for (const role of THEME_COLOR_ROLES) expect(colors[role], role).toMatch(HEX);
  });

  it("uses a theme's own selection colours when they read, and falls back when they don't", () => {
    const selection = (foreground: string) =>
      installedPalette({
        label: "Selection",
        appearance: "dark",
        colors: {
          "editor.background": "#282a36",
          "editor.foreground": "#f8f8f2",
          "list.activeSelectionBackground": "#44475a",
          "list.activeSelectionForeground": foreground,
        },
      }).colors;
    expect(selection("#f8f8f2")).toMatchObject({
      accentSurface: "#44475a",
      accentSurfaceForeground: "#f8f8f2",
    });
    expect(selection("#4a4d5e").accentSurfaceForeground).not.toBe("#4a4d5e");
  });

  it.each(VARIANTS)("%s keeps text readable on the surfaces it sits on", (_name, variant) => {
    const { colors } = installedPalette(variant);
    const readable: ReadonlyArray<readonly [string, string]> = [
      [colors.text, colors.canvas],
      [colors.textMuted, colors.canvas],
      [colors.sidebarForeground, colors.sidebar],
      [colors.accentForeground, colors.accent],
      [colors.messageActionForeground, colors.messageAction],
      [colors.terminalForeground, colors.terminalBackground],
      [colors.errorForeground, colors.errorSurface],
      [colors.warningForeground, colors.warningSurface],
      [colors.error, colors.canvas],
      [colors.placeholder, colors.surfaceRaised],
      [colors.accentSurfaceForeground, colors.accentSurface],
    ];
    for (const [ink, surface] of readable) {
      expect(themeColorContrastRatio(ink, surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(
        4.4,
      );
    }
    // The accent must show on the canvas.
    expect(themeColorContrastRatio(colors.accent, colors.canvas)).toBeGreaterThanOrEqual(1.1);
  });

  it.each(VARIANTS)("%s builds the app's theme variables", (_name, variant) => {
    const { colors, signal } = installedPalette(variant);
    const variables = createMobileThemeVariables(
      colors,
      variant.appearance,
      colors.muted,
      [colors.messageAction, colors.messageActionForeground],
      signal,
    );
    for (const [name, value] of Object.entries(variables)) {
      expect(value, name).not.toMatch(/undefined|NaN/);
    }
  });

  it("keeps Dracula's own colours where it sets them", () => {
    const [dracula] = DRACULA.variants;
    const { colors, signal, ansi } = installedPalette(dracula!);
    expect(colors).toMatchObject({
      canvas: "#282a36",
      text: "#f8f8f2",
      codeForeground: "#f8f8f2",
      sidebar: "#21222c",
      accent: "#6272a4",
      focus: "#6272a4",
      messageAction: "#44475a",
      messageActionForeground: "#f8f8f2",
      terminalBackground: "#282a36",
      terminalForeground: "#f8f8f2",
    });
    expect(signal).toEqual({ ok: "#50fa7b", info: "#8be9fd" });
    expect(ansi).toHaveLength(16);
    expect(ansi[1]).toBe("#ff5555");
    expect(ansi[15]).toBe("#ffffff");
  });

  it("keeps Catppuccin Latte light with its own canvas, text and accent", () => {
    const latte = CATPPUCCIN.variants.find((v) => v.label === "Catppuccin Latte")!;
    expect(latte.appearance).toBe("light");
    expect(installedPalette(latte).colors).toMatchObject({
      canvas: "#eff1f5",
      text: "#4c4f69",
      accent: "#8839ef",
      sidebar: "#e6e9ef",
    });
  });

  it("works around a transparent focus border, a faint error and unreadable text", () => {
    const [pale, translucent, pane] = EDGE_CASES.variants;
    const paleColors = installedPalette(pale!).colors;
    // The transparent focusBorder is skipped; the half-opaque button is the accent.
    expect(paleColors.accent).not.toBe(paleColors.canvas);
    expect(paleColors.text).not.toBe("#c8c8c0");
    const translucentColors = installedPalette(translucent!).colors;
    // The editor's 53% blue-black over black, and errorForeground for the editor's faint red.
    expect(translucentColors.canvas).toBe("#09121b");
    expect(translucentColors.error).toBe("#ff5555");
    expect(installedPalette(pane!).colors.canvas).toBe("#000000");
  });

  it("keeps borders and the switch's on-track visible when a theme's own would vanish", () => {
    const colors = installedPalette({
      label: "Borderless",
      appearance: "dark",
      colors: {
        "editor.background": "#1e1e1e",
        "sideBar.background": "#252526",
        // Transparent, then the canvas itself, then the side bar itself.
        "panel.border": "#00000000",
        "editorGroup.border": "#1e1e1e",
        "sideBar.border": "#252526",
        // A button as grey as the muted ink the switch's off-track is drawn in.
        descriptionForeground: "#9d9d9d",
        "button.background": "#9d9d9d",
        focusBorder: "#0e639c",
      },
    }).colors;
    const apart = (a: string, b: string) => themeColorContrastRatio(a, b) >= 1.1;
    expect(apart(colors.border, colors.canvas)).toBe(true);
    expect(apart(colors.sidebarBorder, colors.sidebar)).toBe(true);
    expect(colors.messageAction).toBe("#0e639c");
    expect(apart(colors.messageAction, colors.iconMuted)).toBe(true);
  });

  it("keeps the switch's on-track apart from its off-track when the theme's accent is the muted ink", () => {
    const colors = installedPalette({
      label: "Grey",
      appearance: "dark",
      colors: {
        "editor.background": "#1e1e1e",
        descriptionForeground: "#9d9d9d",
        "button.background": "#9d9d9d",
      },
    }).colors;
    expect(themeColorContrastRatio(colors.messageAction, colors.iconMuted)).toBeGreaterThanOrEqual(
      1.1,
    );
  });

  it("keeps the canvas border apart from the cards it also edges", () => {
    const colors = installedPalette({
      label: "Card-coloured border",
      appearance: "dark",
      colors: {
        "editor.background": "#1e1e1e",
        "editorWidget.background": "#3c3c3c",
        // Apart from the canvas, but the cards' own colour.
        "panel.border": "#3c3c3c",
      },
    }).colors;
    const apart = (a: string, b: string) => themeColorContrastRatio(a, b) >= 1.1;
    expect(colors.surface).toBe("#3c3c3c");
    expect(apart(colors.border, colors.canvas)).toBe(true);
    expect(apart(colors.border, colors.surface)).toBe(true);
  });

  it("keeps the canvas border apart from grouped and raised cards too (Dark Modern)", () => {
    const colors = installedPalette({
      label: "Dark Modern",
      appearance: "dark",
      colors: { "editor.background": "#1f1f1f", "panel.border": "#2b2b2b" },
    }).colors;
    const apart = (a: string, b: string) => themeColorContrastRatio(a, b) >= 1.1;
    for (const card of [colors.canvas, colors.surface, colors.muted, colors.surfaceRaised])
      expect(apart(colors.border, card), card).toBe(true);
  });

  it("judges the switch's on-track as shipped, in rounded hex", () => {
    // A translucent button that stands apart composited, but not rounded.
    const colors = installedPalette({
      label: "Rounding action",
      appearance: "dark",
      colors: {
        "editor.background": "#000000",
        "editorWidget.background": "#252525",
        "button.background": "#58585880",
      },
    }).colors;
    for (const surface of [colors.canvas, colors.surfaceRaised, colors.iconMuted])
      expect(
        themeColorContrastRatio(colors.messageAction, surface),
        surface,
      ).toBeGreaterThanOrEqual(1.1);
  });

  it("judges the input as shipped, in rounded hex", () => {
    // A translucent input that stands apart composited, but not once rounded to its hex.
    const colors = installedPalette({
      label: "Rounding input",
      appearance: "dark",
      colors: { "editor.background": "#000000", "input.background": "#f6f6f680" },
    }).colors;
    // The case only bites with this action colour, against which the theme's input ships short.
    expect(colors.messageAction).toBe("#346bf1");
    expect(colors.input).not.toBe("#7b7b7b");
    for (const against of [colors.canvas, colors.messageAction])
      expect(themeColorContrastRatio(colors.input, against), against).toBeGreaterThanOrEqual(1.1);
  });

  it("judges a border as shipped, in rounded hex", () => {
    // Composited, this border stands apart from the cards by a hair; rounded, it would not.
    const colors = installedPalette({
      label: "Rounding",
      appearance: "dark",
      colors: {
        "editor.background": "#000000",
        "editorWidget.background": "#252525",
        "panel.border": "#f5f5f52e",
      },
    }).colors;
    expect(themeColorContrastRatio(colors.border, colors.canvas)).toBeGreaterThanOrEqual(1.1);
    expect(themeColorContrastRatio(colors.border, colors.surface)).toBeGreaterThanOrEqual(1.1);
  });

  it("gives the switch's on-track the best contrast left when nothing stands apart from everything", () => {
    // A black canvas, white raised surfaces, and the stock accent as the muted ink and the button:
    // no candidate stands apart from all three.
    const accent = NOLI_CODE_DARK_THEME_COLORS.accent;
    const colors = installedPalette({
      label: "Contrived",
      appearance: "dark",
      colors: {
        "editor.background": "#000000",
        "editorWidget.background": "#ffffff",
        "dropdown.background": "#ffffff",
        descriptionForeground: accent,
        "button.background": accent,
        focusBorder: accent,
      },
    }).colors;
    const worst = (color: string) =>
      Math.min(
        ...[colors.canvas, colors.surfaceRaised, colors.iconMuted].map((surface) =>
          themeColorContrastRatio(color, surface),
        ),
      );
    expect(worst(colors.messageAction)).toBeGreaterThan(worst(accent));
    for (const candidate of ["#ffffff", "#000000", "#808080", accent])
      expect(worst(colors.messageAction)).toBeGreaterThanOrEqual(worst(candidate));
  });

  it("keeps the side bar's border visible on a side bar of the theme's own", () => {
    // A side bar the very colour of the border derived for the canvas.
    const derivedBorder = installedPalette({
      label: "Plain",
      appearance: "dark",
      colors: { "editor.background": "#1e1e1e" },
    }).colors.sidebarBorder;
    const colors = installedPalette({
      label: "Two-tone",
      appearance: "dark",
      colors: { "editor.background": "#1e1e1e", "sideBar.background": derivedBorder },
    }).colors;
    expect(colors.sidebar).toBe(derivedBorder);
    expect(themeColorContrastRatio(colors.sidebarBorder, colors.sidebar)).toBeGreaterThanOrEqual(
      1.1,
    );
  });

  it("keeps a theme's own border when it shows", () => {
    const colors = installedPalette({
      label: "Bordered",
      appearance: "dark",
      colors: { "editor.background": "#1e1e1e", "panel.border": "#80808059" },
    }).colors;
    // #808080 at 35% over #1e1e1e.
    expect(colors.border).toBe("#404040");
  });

  it("keeps derived borders visible on a pure black canvas", () => {
    const colors = installedPalette({
      label: "Black",
      appearance: "dark",
      colors: { "editor.background": "#000000" },
    }).colors;
    expect(themeColorContrastRatio(colors.border, colors.canvas)).toBeGreaterThanOrEqual(1.1);
    expect(themeColorContrastRatio(colors.sidebarBorder, colors.sidebar)).toBeGreaterThanOrEqual(
      1.1,
    );
  });

  it("works a variant out once", () => {
    const [dracula] = DRACULA.variants;
    expect(installedPalette(dracula!)).toBe(installedPalette(dracula!));
  });
});
