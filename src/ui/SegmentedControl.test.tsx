import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { TOUCH_TARGET } from "./metrics";
import { SegmentedControl } from "./SegmentedControl";
import { ThemeProvider } from "./theme";

describe("SegmentedControl", () => {
  it("gives every segment the platform's minimum hit target on its own", async () => {
    await render(
      <ThemeProvider appearance="dark">
        <SegmentedControl
          accessibilityLabel="Appearance"
          segments={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          value="system"
          onChange={() => undefined}
          testID="segments"
        />
      </ThemeProvider>,
    );
    expect(TOUCH_TARGET).toBeGreaterThanOrEqual(44);
    for (const value of ["system", "light", "dark"]) {
      const style = StyleSheet.flatten(screen.getByTestId(`segments.${value}`).props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(TOUCH_TARGET);
    }
  });
});
