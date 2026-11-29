import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import {
  createNavigationContainerRef,
  createPathConfigForStaticNavigation,
  getStateFromPath,
  type NavigationState,
} from "@react-navigation/native";
import { act, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import type * as ReactNative from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  contrastFailures,
  DEVICE,
  routeSubtree,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../__render__/render-checks";
import { savedAppearance, type MemoryFile } from "../__render__/memory-file";
import { ThemedNavigation } from "../App";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { DRACULA_THEME } from "../appearance/__fixtures__/themes";
import {
  BUNDLED_THEME,
  mobileColorsFor,
  toRecord,
  variantFor,
  type ThemeRecord,
} from "../ui/theme";
import { RootStack } from "./index";
import { LINKING } from "./linking";
import { ROUTE_MAP, type RouteMapEntry } from "./route-map";
import { AppDataContext } from "../data";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";

// LegendList mounts rows only after native layout; render the first three.
jest.mock("@legendapp/list/react-native", () => {
  const { View } = jest.requireActual<typeof ReactNative>("react-native");
  return {
    LegendList: <T,>(props: {
      data: readonly T[];
      keyExtractor: (item: T) => string;
      renderItem: (info: { item: T; index: number }) => React.ReactElement;
      testID?: string;
    }) => (
      <View testID={props.testID}>
        {props.data.slice(0, 3).map((item, index) => (
          <View key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</View>
        ))}
      </View>
    ),
  };
});

const linkingConfig = {
  initialRouteName: LINKING.config.initialRouteName,
  screens: createPathConfigForStaticNavigation(RootStack, LINKING.config, true)!,
};

beforeEach(() => setDevice());

/** Renders `entry` under a saved appearance and returns its route subtree. */
async function renderRoute(file: MemoryFile, entry: RouteMapEntry) {
  const ref = createNavigationContainerRef();
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <AppDataContext value={idleAppData()}>
        <AppearanceProvider file={file}>
          <ThemedNavigation navigationRef={ref} />
        </AppearanceProvider>
      </AppDataContext>
    </SafeAreaProvider>,
  );
  await screen.findByTestId("home.screen");
  const state = getStateFromPath(entry.path, linkingConfig);
  // getStateFromPath returns a partial state, which resetRoot accepts and rehydrates.
  if (state) await act(async () => ref.resetRoot(state as unknown as NavigationState));
  await screen.findByTestId(entry.testID);
  return routeSubtree(screen.toJSON(), entry.testID);
}

describe.each(["light", "dark"] as Appearance[])(
  `routes on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it.each(ROUTE_MAP.map((entry) => [entry.route, entry] as const))("%s", async (_r, entry) => {
      const route = await renderRoute(savedAppearance({ mode: appearance }), entry);
      const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
      expect(contrastFailures(route, screenColour)).toEqual([]);
      expect(stable(route)).toMatchSnapshot();
    });
  },
);

/** One theme installed from Open VSX (Dracula 2.25.1, the real package's record). */
const INSTALLED: ThemeRecord = toRecord(DRACULA_THEME);
const INSTALLED_ROUTES = [
  "Home",
  "Thread",
  "SessionSheet",
  "Changes",
  "Terminal",
  "SettingsHome",
  "Appearance",
  "Metrics",
];

describe(`routes on ${DEVICE.name}, installed ${INSTALLED.name}`, () => {
  it.each(
    ROUTE_MAP.filter((entry) => INSTALLED_ROUTES.includes(entry.route)).map(
      (entry) => [entry.route, entry] as const,
    ),
  )("%s", async (_r, entry) => {
    const file = savedAppearance({ theme: INSTALLED.id, mode: "dark" }, [INSTALLED]);
    const route = await renderRoute(file, entry);
    const screenColour = mobileColorsFor(variantFor(INSTALLED, "dark")).screen;
    expect(screenColour).not.toBe(mobileColorsFor(variantFor(BUNDLED_THEME, "dark")).screen);
    expect(contrastFailures(route, screenColour)).toEqual([]);
    expect(stable(route)).toMatchSnapshot();
  });
});

/**
 * The largest accessibility text size: iOS AX5 Dynamic Type
 * (about 310 % body) and Android's 200 % font scale, on every primary
 * surface. Contrast still holds; the baselines show what wraps.
 */
const LARGEST_TEXT = Platform.OS === "ios" ? 3.1 : 2;
const PRIMARY_ROUTES = [
  "Home",
  "Thread",
  "Agents",
  "Changes",
  "Terminal",
  "Tasks",
  "Metrics",
  "SettingsHome",
  "Share",
];

describe(`primary routes on ${DEVICE.name} at the largest text size`, () => {
  beforeEach(() => setDevice(LARGEST_TEXT));

  it.each(
    ROUTE_MAP.filter((entry) => PRIMARY_ROUTES.includes(entry.route)).map(
      (entry) => [entry.route, entry] as const,
    ),
  )("%s", async (_r, entry) => {
    const route = await renderRoute(savedAppearance({ mode: "dark" }), entry);
    const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, "dark")).screen;
    expect(contrastFailures(route, screenColour)).toEqual([]);
    expect(stable(route)).toMatchSnapshot();
  });
});
