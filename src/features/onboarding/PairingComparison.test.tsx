import { comparisonEmoji } from "@melonsmasher/noli-presentation/pairing";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { setDevice } from "../../__render__/render-checks";
import { ThemeProvider } from "../../ui/theme";
import { comparisonLabel, comparisonRows, PairingComparison } from "./PairingComparison";

const CODE = "3f9a-1c0e-7b2d-4a68";
const NAMES = [
  "Flower",
  "Guitar",
  "Gift",
  "Cake",
  "Horse",
  "Clock",
  "Paperclip",
  "Scissors",
  "Mushroom",
  "Hourglass",
  "Panda",
];

async function show(code = CODE, onViewChange = jest.fn(), view: "emoji" | "code" = "emoji") {
  await render(
    <ThemeProvider appearance="light">
      <PairingComparison code={code} view={view} onViewChange={onViewChange} />
    </ThemeProvider>,
  );
}

const rowLengths = () =>
  screen
    .getAllByTestId(/^pair\.emoji\.row\.\d+$/)
    .map((row) => within(row).getAllByTestId(/^pair\.emoji\.\d+$/).length);

async function layOut(width: number) {
  await fireEvent(screen.getByTestId("pair.emoji"), "layout", {
    nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } },
  });
}

beforeEach(() => setDevice());

describe("comparisonRows", () => {
  it("lays out 6 + 5 on a phone, 11 on a tablet and 4 + 4 + 3 at accessibility sizes", () => {
    expect(comparisonRows(null, 1)).toEqual([6, 5]);
    expect(comparisonRows(370, 1)).toEqual([6, 5]);
    expect(comparisonRows(800, 1)).toEqual([11]);
    expect(comparisonRows(370, 1.8)).toEqual([4, 4, 3]);
    // Dynamic Type beyond the names' cap doesn't shrink the grid further.
    expect(comparisonRows(800, 3)).toEqual(comparisonRows(800, 1.8));
    for (const width of [200, 300, 400, 500, 600, 700, 800, 1000, 1400])
      for (const scale of [1, 1.3, 1.8]) {
        const rows = comparisonRows(width, scale);
        expect(rows.reduce((sum, length) => sum + length, 0)).toBe(11);
        // Balanced: no row more than one longer than another (never 8 + 3).
        expect(Math.max(...rows) - Math.min(...rows)).toBeLessThanOrEqual(1);
      }
  });
});

describe("PairingComparison", () => {
  it("shows the 11 emoji, each named underneath, in the code's order", async () => {
    await show();
    const emoji = comparisonEmoji(CODE);
    expect(emoji.map((item) => item.name)).toEqual(NAMES);
    emoji.forEach((item, index) => {
      expect(
        screen.getByTestId(`pair.emoji.${index}.glyph`, { includeHiddenElements: true }),
      ).toHaveTextContent(item.emoji);
      expect(screen.getByTestId(`pair.emoji.${index}.name`)).toHaveTextContent(item.name);
    });
  });

  it("uses two balanced rows of equal cells on a phone and one row on a tablet", async () => {
    await show();
    expect(rowLengths()).toEqual([6, 5]);
    await layOut(340);
    expect(rowLengths()).toEqual([6, 5]);
    const widths = NAMES.map(
      (_, index) => StyleSheet.flatten(screen.getByTestId(`pair.emoji.${index}`).props.style).width,
    );
    expect(new Set(widths)).toEqual(new Set([`${100 / 6}%`]));
    await layOut(900);
    expect(rowLengths()).toEqual([11]);
  });

  it("gives larger text sizes fewer, wider cells instead of clipping names", async () => {
    setDevice(1.8);
    await show();
    await layOut(340);
    expect(rowLengths()).toEqual([4, 4, 3]);
  });

  it("reads the names in order and hides the glyphs from screen readers", async () => {
    await show();
    const grid = screen.getByTestId("pair.emoji");
    expect(grid).toHaveProp("accessible", true);
    expect(grid).toHaveProp("accessibilityLabel", comparisonLabel(comparisonEmoji(CODE)));
    expect(grid).toHaveProp(
      "accessibilityLabel",
      `Comparison emoji, in order: ${NAMES.join(", ")}`,
    );
    for (let index = 0; index < 11; index++) {
      const glyph = screen.getByTestId(`pair.emoji.${index}.glyph`, {
        includeHiddenElements: true,
      });
      expect(glyph).toHaveProp("accessibilityElementsHidden", true);
      expect(glyph).toHaveProp("importantForAccessibility", "no-hide-descendants");
      // Names follow Dynamic Type up to the caption cap, never fixed.
      expect(screen.getByTestId(`pair.emoji.${index}.name`)).toHaveProp(
        "maxFontSizeMultiplier",
        1.8,
      );
    }
  });

  it("switches to the code for older desktops and back", async () => {
    const onViewChange = jest.fn();
    await show(CODE, onViewChange);
    expect(screen.getByTestId("pair.view")).toHaveTextContent("Compare a code instead");
    await fireEvent.press(screen.getByTestId("pair.view"));
    expect(onViewChange).toHaveBeenCalledWith("code");
    await show(CODE, onViewChange, "code");
    expect(screen.getByTestId("pair.code")).toHaveTextContent(CODE);
    expect(screen.queryByTestId("pair.emoji")).toBeNull();
    await fireEvent.press(screen.getByTestId("pair.view"));
    expect(onViewChange).toHaveBeenLastCalledWith("emoji");
  });

  it.each(["3f9a1c0e7b2d4a68", "3F9A-1C0E-7B2D-4A68", "3f9a-1c0e-7b2d", ""])(
    "shows an alert and nothing to compare for the malformed code %j",
    async (code) => {
      await show(code);
      expect(screen.getByTestId("pair.malformed")).toHaveTextContent(/malformed/);
      expect(screen.getByTestId("pair.malformed")).toHaveProp("accessibilityRole", "alert");
      expect(screen.queryByTestId("pair.emoji")).toBeNull();
      expect(screen.queryByTestId("pair.code")).toBeNull();
      expect(screen.queryByTestId("pair.view")).toBeNull();
    },
  );
});
