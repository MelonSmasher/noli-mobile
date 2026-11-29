import { paletteFor } from "@melonsmasher/noli-presentation/themes";
import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { toRecord, type ThemeRecord } from "./record";
import { TEXT_CONTRAST, mobileColorsFor, roleContrast } from "./roles";
import { terminalPaletteFor } from "./terminal";
import { BUNDLED_THEME, ThemeProvider, terminalVariantOf, variantFor } from "./ThemeProvider";
import {
  SYNTAX_SCOPES,
  useDiffColors,
  useMarkdownColors,
  useSyntaxColors,
  useTerminalColors,
} from "./tokens";
import {
  CATPPUCCIN_THEME,
  DRACULA_THEME,
  EDGE_CASES_THEME,
} from "../../appearance/__fixtures__/themes";

const DRACULA = toRecord(DRACULA_THEME);
const CATPPUCCIN = toRecord(CATPPUCCIN_THEME);
/** Light only: its "Pale, transparent focus" variant is its only light one. */
const LIGHT_ONLY: ThemeRecord = {
  ...toRecord(EDGE_CASES_THEME),
  variants: toRecord(EDGE_CASES_THEME).variants.filter((v) => v.appearance === "light"),
};

/** xterm's built-in ANSI colours (terminal-overlay.ts), the default per index. */
const XTERM_ANSI = [
  "#2e3436",
  "#cc0000",
  "#4e9a06",
  "#c4a000",
  "#3465a4",
  "#75507b",
  "#06989a",
  "#d3d7cf",
  "#555753",
  "#ef2929",
  "#8ae234",
  "#fce94f",
  "#729fcf",
  "#ad7fa8",
  "#34e2e2",
  "#eeeeec",
];

describe("syntax tokens", () => {
  it("maps highlight.js scopes as desktop CodeBlock.svelte does", () => {
    expect(SYNTAX_SCOPES).toEqual({
      keyword: "keyword",
      "selector-tag": "keyword",
      literal: "keyword",
      string: "string",
      attr: "string",
      addition: "string",
      number: "number",
      type: "number",
      built_in: "number",
      comment: "comment",
      meta: "comment",
      title: "title",
      section: "title",
    });
  });

  it.each(
    [BUNDLED_THEME, DRACULA, CATPPUCCIN].flatMap((t) =>
      t.variants.map((v) => [v.label, v] as const),
    ),
  )(
    "%s: tokens follow accent/ok/warn/muted/info and stay readable on code",
    async (_label, variant) => {
      const theme: ThemeRecord = { ...BUNDLED_THEME, variants: [variant] };
      let seen: Record<string, string> = {};
      function Probe() {
        seen = {
          ...useSyntaxColors(),
          ...prefix("md.", useMarkdownColors()),
          ...prefix("diff.", useDiffColors()),
        };
        return <Text>probe</Text>;
      }
      await render(
        <ThemeProvider theme={theme} appearance={variant.appearance}>
          <Probe />
        </ThemeProvider>,
      );
      await screen.findByText("probe");
      const colors = mobileColorsFor(variant);
      const palette = paletteFor(variant);
      expect(seen).toMatchObject({
        keyword: colors.accentText,
        string: colors.okText,
        number: colors.warnText,
        comment: colors.muted,
        title: colors.infoText,
        "md.link": colors.accentText,
        "md.codeBackground": palette["--panel-raised"],
        "md.quoteRule": palette["--border-strong"],
        "diff.addRule": palette["--ok"],
        "diff.delRule": palette["--bad"],
      });
      for (const token of ["keyword", "string", "number", "comment", "title", "md.link"]) {
        expect(roleContrast(seen[token]!, colors.codeBackground)).toBeGreaterThanOrEqual(
          TEXT_CONTRAST,
        );
      }
    },
  );
});

function prefix(p: string, values: object): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [`${p}${k}`, v as string]));
}

describe("terminal colours", () => {
  it("uses the theme's ANSI, background and foreground and xterm's default for the rest", () => {
    const palette = terminalPaletteFor(DRACULA.variants[0]!);
    expect(palette.ansi).toHaveLength(16);
    expect(palette.ansi[1]).toBe("#FF5555");
    expect(palette.background).toBe("#282A36");
    expect(palette.foreground).toBe("#F8F8F2");
    // Dracula sets no cursor or selection: the palette's text and border, as desktop.
    const p = paletteFor(DRACULA.variants[0]!);
    expect(palette.cursor).toBe(p["--text"]);
    expect(palette.selection).toBe(p["--border"]);
  });

  it("falls back to xterm's colour per index the theme leaves out", () => {
    const bare = toRecord({
      ...BUNDLED_THEME,
      variants: [
        {
          label: "Bare",
          appearance: "dark",
          colors: { "editor.background": "#000000", "terminal.ansiRed": "#ff0001" },
        },
      ],
    });
    const palette = terminalPaletteFor(bare.variants[0]!);
    expect(palette.ansi).toEqual(XTERM_ANSI.map((c, i) => (i === 1 ? "#ff0001" : c)));
    expect(palette.background).toBe(paletteFor(bare.variants[0]!)["--bg"]);
  });

  it("is always dark: the dark slot in light mode, Evergruv dark for a light-only theme", async () => {
    expect(terminalVariantOf(CATPPUCCIN, { dark: "Catppuccin Frappé" }).label).toBe(
      "Catppuccin Frappé",
    );
    expect(terminalVariantOf(LIGHT_ONLY).label).toBe(variantFor(BUNDLED_THEME, "dark").label);

    let seen = terminalPaletteFor(BUNDLED_THEME.variants[0]!);
    function Probe() {
      seen = useTerminalColors();
      return <Text>probe</Text>;
    }
    await render(
      <ThemeProvider theme={CATPPUCCIN} appearance="light" slots={{ dark: "Catppuccin Frappé" }}>
        <Probe />
      </ThemeProvider>,
    );
    await screen.findByText("probe");
    expect(seen).toEqual(
      terminalPaletteFor(variantFor(CATPPUCCIN, "dark", { dark: "Catppuccin Frappé" })),
    );
  });
});
