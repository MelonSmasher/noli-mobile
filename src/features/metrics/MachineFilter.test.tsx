import { render, screen } from "@testing-library/react-native";
import type { ReactElement, ReactNode } from "react";

import { ThemeProvider } from "../../ui/theme";
import { machineFilterItems, useMachineFilterHeader, type MachineFilter } from "./MachineFilter";

// Metrics' machine filter: T3 UsageRouteScreen's header
// environment menu, replacing the chips each tab drew above its content.

let mockIndex = 0;
const mockSetOptions = jest.fn();
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({
    setOptions: mockSetOptions,
    getState: () => ({ index: mockIndex }),
    getParent: () => ({ goBack: jest.fn() }),
  }),
}));

jest.mock("@react-native-menu/menu", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    MenuView: ({
      children,
      testID,
      actions,
      onPressAction,
    }: {
      children: ReactNode;
      testID?: string;
      actions: unknown;
      onPressAction: unknown;
    }) => (
      <MockView testID={testID} {...{ actions, onPressAction }}>
        {children}
      </MockView>
    ),
  };
});

const onPick = jest.fn();
const FLEET: MachineFilter = {
  options: [
    { key: "srv-1", label: "Studio", subtitle: "120k" },
    { key: "srv-2", label: "Laptop", subtitle: "4k" },
  ],
  picked: null,
  onPick,
  allLabel: "All machines",
  testID: "metrics.machines",
};

function Probe({ filter }: { readonly filter: MachineFilter | null }) {
  useMachineFilterHeader(filter);
  return null;
}

async function header(filter: MachineFilter | null) {
  mockSetOptions.mockClear();
  await render(
    <ThemeProvider appearance="light">
      <Probe filter={filter} />
    </ThemeProvider>,
  );
  const { headerRight } = mockSetOptions.mock.calls.at(-1)![0] as {
    headerRight?: () => ReactElement;
  };
  if (!headerRight) return null;
  await render(<ThemeProvider appearance="light">{headerRight()}</ThemeProvider>);
  return headerRight;
}

beforeEach(() => {
  mockIndex = 0;
  onPick.mockClear();
});

test("all machines first, then each machine with its amount, the shown one checked", () => {
  expect(machineFilterItems({ ...FLEET, picked: "srv-2" })).toEqual([
    { id: "all", title: "All machines", checked: false },
    { id: "machine:srv-1", title: "Studio", subtitle: "120k", checked: false },
    { id: "machine:srv-2", title: "Laptop", subtitle: "4k", checked: true },
  ]);
  expect(
    machineFilterItems({ ...FLEET, allLabel: null, picked: "srv-1" }).map((i) => i.id),
  ).toEqual(["machine:srv-1", "machine:srv-2"]);
});

test("the header holds the filter beside the sheet's close button and picks from the menu", async () => {
  await header(FLEET);
  expect(screen.getByTestId("metrics.machines")).toBeOnTheScreen();
  expect(screen.getByTestId("sheet.close")).toBeOnTheScreen();
  expect(screen.getByTestId("metrics.machines").props.accessibilityLabel).toBe("Machine: all");
  const menu = screen.getByTestId("metrics.machinesMenu");
  const select = menu.props.onPressAction as (event: { nativeEvent: { event: string } }) => void;
  // Choose by the ids the native menu was given, cut at a NUL as iOS's bridge does.
  const native = (menu.props.actions as { id: string }[]).map((action) => action.id);
  const echo = (index: number) =>
    select({ nativeEvent: { event: native[index]!.split("\u0000")[0]! } });
  echo(2);
  expect(onPick).toHaveBeenLastCalledWith("srv-2");
  echo(0);
  expect(onPick).toHaveBeenLastCalledWith(null);
});

test("pushed from Settings, the header has the filter and no close button", async () => {
  mockIndex = 1;
  await header({ ...FLEET, picked: "srv-1" });
  expect(screen.getByTestId("metrics.machines").props.accessibilityLabel).toBe("Machine: Studio");
  expect(screen.queryByTestId("sheet.close")).toBeNull();
});

test("nothing to filter leaves only the close button, or nothing when pushed", async () => {
  await header(null);
  expect(screen.queryByTestId("metrics.machines")).toBeNull();
  expect(screen.getByTestId("sheet.close")).toBeOnTheScreen();
  mockIndex = 1;
  expect(await header(null)).toBeNull();
});
