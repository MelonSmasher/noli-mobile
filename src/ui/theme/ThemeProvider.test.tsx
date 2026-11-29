import { render, screen } from "@testing-library/react-native";
import * as SystemUI from "expo-system-ui";
import { Text } from "react-native";

import { mobileColorsFor } from "./roles";
import { BUNDLED_THEME, ThemeProvider, useTheme, variantFor } from "./ThemeProvider";

jest.mock("expo-system-ui", () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const screenColour = (appearance: "light" | "dark") =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

function Appearance({ testID }: { readonly testID: string }) {
  return <Text testID={testID}>{useTheme().appearance}</Text>;
}

beforeEach(() => jest.mocked(SystemUI.setBackgroundColorAsync).mockClear());

describe("ThemeProvider native background", () => {
  it("is set by the root provider to its screen colour", async () => {
    await render(
      <ThemeProvider appearance="light">
        <Appearance testID="root" />
      </ThemeProvider>,
    );
    expect(SystemUI.setBackgroundColorAsync).toHaveBeenCalledWith(screenColour("light"));
  });

  it("is left alone by nested preview providers, which still theme their subtree", async () => {
    await render(
      <ThemeProvider appearance="light">
        <Appearance testID="root" />
        <ThemeProvider appearance="dark">
          <Appearance testID="preview" />
        </ThemeProvider>
      </ThemeProvider>,
    );
    expect(screen.getByTestId("root")).toHaveTextContent("light");
    expect(screen.getByTestId("preview")).toHaveTextContent("dark");
    expect(jest.mocked(SystemUI.setBackgroundColorAsync).mock.calls).toEqual([
      [screenColour("light")],
    ]);
  });
});
