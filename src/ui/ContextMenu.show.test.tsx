import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, UIManager } from "react-native";

import { ContextMenu } from "./ContextMenu";
import { IconButton } from "./IconButton";
import { ThemeProvider } from "./theme";

// The package's Android menu view, the one Metro bundles there (Jest resolves
// the iOS one), so `show()` runs the package's own (patched) code.
jest.mock("@react-native-menu/menu", () => ({
  ...jest.requireActual("@react-native-menu/menu"),
  MenuView: jest.requireActual("@react-native-menu/menu/src/UIMenuView.android").default,
}));

const SHOW = 1;
const originalOS = Platform.OS;

beforeEach(() => {
  // The view manager's command map, as the native module reports it.
  jest
    .spyOn(UIManager, "getViewManagerConfig")
    .mockReturnValue({ Commands: { show: SHOW } } as never);
  jest.spyOn(UIManager, "dispatchViewManagerCommand").mockImplementation(() => undefined);
});

afterEach(() => {
  Platform.OS = originalOS;
  jest.restoreAllMocks();
});

describe("ContextMenu's Android show", () => {
  it("dispatches show with an args array, which Android's command bridge requires", async () => {
    Platform.OS = "android";
    await render(
      <ThemeProvider appearance="dark">
        <ContextMenu trigger="press" items={[{ id: "find", title: "Find" }]} onSelect={() => {}}>
          {(open) => (
            <IconButton icon="more" accessibilityLabel="More" onPress={open} testID="more" />
          )}
        </ContextMenu>
      </ThemeProvider>,
    );
    fireEvent.press(screen.getByTestId("more"));
    const dispatch = jest.mocked(UIManager.dispatchViewManagerCommand);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [, command, args] = dispatch.mock.calls[0] ?? [];
    expect(command).toBe(SHOW);
    // Undefined reaches the native module as null: "UnexpectedNativeTypeException:
    // expected Array, got a null", which crashed the app on a menu button's tap.
    expect(Array.isArray(args)).toBe(true);
  });
});
