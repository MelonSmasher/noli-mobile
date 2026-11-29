import { fireEvent, render, screen } from "@testing-library/react-native";

import { ThemeProvider } from "../../ui/theme";
import { chipsCut, MachineChips } from "./FleetRibbon";

const chips = ["workstation", "laptop", "build-host"].map((label) => ({
  key: label,
  label,
  detail: "$1,234.56",
  color: "",
}));

it("fades the chip row's trailing edge only while chips run past it", async () => {
  await render(
    <ThemeProvider appearance="dark">
      <MachineChips
        chips={chips}
        picked={null}
        onPick={() => undefined}
        accessibilityLabel="Show usage for"
        testID="chips"
      />
    </ThemeProvider>,
  );
  const row = screen.getByTestId("chips");
  expect(screen.queryByTestId("chips.fade")).toBeNull();
  await fireEvent(row, "layout", {
    nativeEvent: { layout: { width: 360, height: 44, x: 0, y: 0 } },
  });
  await fireEvent(row, "contentSizeChange", 620, 44);
  expect(screen.getByTestId("chips.fade")).toBeTruthy();
  // Scrolled to the end: nothing is cut off any more.
  await fireEvent.scroll(row, { nativeEvent: { contentOffset: { x: 260, y: 0 } } });
  expect(screen.queryByTestId("chips.fade")).toBeNull();
});

it("never fades a row whose chips fit", () => {
  expect(chipsCut({ width: 360, content: 300, offset: 0 })).toBe(false);
  expect(chipsCut({ width: 0, content: 300, offset: 0 })).toBe(false);
  expect(chipsCut({ width: 360, content: 620, offset: 100 })).toBe(true);
});
