import {
  createNavigationContainerRef,
  createPathConfigForStaticNavigation,
  getStateFromPath,
  type NavigationState,
  type PartialState,
} from "@react-navigation/native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Linking } from "react-native";
import type * as ReactNative from "react-native";

import { savedAppearance } from "../__render__/memory-file";
import { ThemedNavigation } from "../App";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { EXTRA_ROUTES } from "./extensions";
import { RootStack } from "./index";
import { LINKING } from "./linking";
import { PRESENTED_ROUTES } from "./presented-routes";
import { ROUTE_MAP, SAMPLE } from "./route-map";
import { AppDataContext } from "../data";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";

// LegendList mounts rows only after native layout; render them all.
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
// The variant scheme comes from the app config embedded in the binary.
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { scheme: "noli-test" } },
}));
const linkingConfig = {
  initialRouteName: LINKING.config.initialRouteName,
  screens: createPathConfigForStaticNavigation(RootStack, LINKING.config, true)!,
};

type AnyState = NavigationState | PartialState<NavigationState>;

/** Route names from the root to the focused leaf. */
function focusedPath(state: AnyState | undefined): string[] {
  if (!state) return [];
  const route = state.routes[state.index ?? state.routes.length - 1]!;
  return [route.name, ...focusedPath(route.state)];
}

/** The nested navigator a static screen entry holds, if it holds one. */
function nestedScreens(entry: unknown): Record<string, unknown> | null {
  const screenValue =
    typeof entry === "object" && entry !== null && "screen" in entry ? entry.screen : entry;
  if (typeof screenValue !== "object" || screenValue === null || !("config" in screenValue)) {
    return null;
  }
  const { config } = screenValue;
  return typeof config === "object" && config !== null && "screens" in config
    ? (config.screens as Record<string, unknown>)
    : null;
}

function leafRoutes(screens: Record<string, unknown>): string[] {
  return Object.entries(screens).flatMap(([name, entry]) => {
    const nested = nestedScreens(entry);
    return nested ? leafRoutes(nested) : [name];
  });
}

describe("screen map", () => {
  it("lists every navigator route exactly once", () => {
    const routes = leafRoutes(RootStack.config.screens).filter((name) => !(name in EXTRA_ROUTES));
    expect(ROUTE_MAP.map((entry) => entry.route).sort()).toEqual([...routes].sort());
  });

  it.each(ROUTE_MAP.map((entry) => [entry.route, entry.path] as const))(
    "%s opens from the link %j with Home beneath it",
    (route, path) => {
      const state = getStateFromPath(path, linkingConfig);
      const stack = focusedPath(state);
      expect(stack.at(-1)).toBe(route);
      expect(state?.routes[0]?.name).toBe("Home");
    },
  );

  it("parses thread links into machine and thread params", () => {
    const state = getStateFromPath(`thread/${SAMPLE.machine}/${SAMPLE.thread}`, linkingConfig);
    expect(state?.routes.at(-1)?.params).toEqual({
      machine: SAMPLE.machine,
      thread: SAMPLE.thread,
    });
  });

  it("dismisses on a link exactly the root routes iOS presents over the stack", () => {
    const presented = Object.entries(RootStack.config.screens)
      .filter(([, entry]) => {
        const options = "options" in entry ? entry.options : undefined;
        const presentation =
          options && "presentation" in options ? options.presentation : undefined;
        return presentation !== undefined && presentation !== "card";
      })
      .map(([name]) => name);
    expect(Object.keys(PRESENTED_ROUTES).sort()).toEqual(presented.sort());
  });
});

async function renderAt(path: string) {
  const ref = createNavigationContainerRef();
  await render(
    <AppDataContext value={idleAppData()}>
      <AppearanceProvider file={savedAppearance({ mode: "dark" })}>
        <ThemedNavigation navigationRef={ref} />
      </AppearanceProvider>
    </AppDataContext>,
  );
  await screen.findByTestId("home.screen");
  const state = getStateFromPath(path, linkingConfig);
  // getStateFromPath returns a partial state, which resetRoot accepts and rehydrates.
  if (state) await act(async () => ref.resetRoot(state as unknown as NavigationState));
  return ref;
}

/** The native header config of the screen titled `title` (react-native-screens' props). */
function headerFor(title: string): { hideBackButton?: boolean } {
  type Node = { props: Record<string, unknown>; children: (Node | string)[] | null };
  const found: Record<string, unknown>[] = [];
  const walk = (node: Node | string | null) => {
    if (!node || typeof node === "string") return;
    // The root stack's own (hidden) header for the sheet route shares its title.
    if (node.props.title === title && node.props.hidden === false && "hideBackButton" in node.props)
      found.push(node.props);
    for (const child of node.children ?? []) walk(child);
  };
  const tree = screen.toJSON() as Node | Node[] | null;
  for (const root of Array.isArray(tree) ? tree : [tree]) walk(root);
  // The header config can appear more than once in the tree; every copy must agree.
  expect(found.length).toBeGreaterThan(0);
  expect(new Set(found.map((props) => props.hideBackButton)).size).toBe(1);
  return found[0] as { hideBackButton?: boolean };
}

/** Picks an item from the thread header's native menu, as UIMenu / PopupMenu report it. */
async function chooseThreadMenu(id: string) {
  const menu = await screen.findByTestId("thread.more");
  await fireEvent(menu, "pressAction", { nativeEvent: { event: id } });
}

describe("every route renders a real state", () => {
  it.each(ROUTE_MAP.map((entry) => [entry.route, entry] as const))("%s", async (_route, entry) => {
    await renderAt(entry.path);
    expect(await screen.findByTestId(entry.testID)).toBeOnTheScreen();
  });
});

describe("movement", () => {
  it("opens Changes from the thread header", async () => {
    await renderAt(`thread/${SAMPLE.machine}/${SAMPLE.thread}`);
    await fireEvent.press(await screen.findByTestId("thread.changes"));
    expect(await screen.findByTestId("changes.screen")).toBeOnTheScreen();
  });

  it.each([
    ["terminal", "terminal.screen"],
    ["agents", "agents.sheet"],
    ["session", "session.sheet"],
  ] as const)("the thread header's menu item %s opens %s", async (item, target) => {
    await renderAt(`thread/${SAMPLE.machine}/${SAMPLE.thread}`);
    await chooseThreadMenu(item);
    expect(await screen.findByTestId(target)).toBeOnTheScreen();
  });

  it("leaves Tasks out of the thread menu for a thread with no known project", async () => {
    await renderAt(`thread/${SAMPLE.machine}/${SAMPLE.thread}`);
    const menu = await screen.findByTestId("thread.more");
    const ids = (menu.props.actions as { id: string }[]).map((action) => action.id);
    expect(ids).toEqual(["find", "terminal", "agents", "session"]);
  });

  it("returns home from an unpaired thread", async () => {
    const ref = await renderAt(`thread/${SAMPLE.machine}/${SAMPLE.thread}`);
    await fireEvent.press(await screen.findByTestId("thread.unavailable.home"));
    expect(focusedPath(ref.getRootState())).toEqual(["Home"]);
  });

  it("walks Home → Onboarding, which starts at this phone's mesh stage", async () => {
    await renderAt("");
    await fireEvent.press(await screen.findByTestId("home.pair"));
    expect(await screen.findByTestId("onboarding.screen")).toBeOnTheScreen();
    // Under Jest the runtime opens and never reports a status.
    expect(screen.getByTestId("node.stage.starting")).toBeOnTheScreen();
  });

  it("walks Machines & Noli Mesh → Pair over the Settings sheet", async () => {
    const ref = await renderAt("settings/machines");
    await fireEvent.press(await screen.findByTestId("machines.pair"));
    expect(await screen.findByTestId("pair.sheet")).toBeOnTheScreen();
    expect(rootRoutes(ref)).toEqual(["Home", "Settings", "Pair"]);
  });

  it("opens Machines & Noli Mesh from the Home title, over the Settings list", async () => {
    const ref = await renderAt("");
    await fireEvent.press(await screen.findByTestId("home.title"));
    expect(await screen.findByTestId("machines.screen")).toBeOnTheScreen();
    const settings = ref.getRootState()?.routes.at(-1)?.state;
    expect(settings?.routes.map((route) => route?.name)).toEqual(["SettingsHome", "Machines"]);
  });

  it("opens Metrics from Home's top bar as the sheet's only screen, which closes it", async () => {
    const ref = await renderAt("");
    await fireEvent.press(await screen.findByTestId("home.metrics"));
    expect(await screen.findByTestId("metrics.screen")).toBeOnTheScreen();
    const settings = ref.getRootState()?.routes.at(-1)?.state;
    expect(settings?.routes.map((route) => route?.name)).toEqual(["Metrics"]);
    await fireEvent.press(screen.getByTestId("sheet.close"));
    expect(rootRoutes(ref)).toEqual(["Home"]);
  });

  it("keeps Metrics' back button under Settings, with no close button of its own", async () => {
    await renderAt("settings");
    await fireEvent.press(await screen.findByTestId("settings.metrics"));
    expect(await screen.findByTestId("metrics.screen")).toBeOnTheScreen();
    // Only Settings' own close button, on the screen below.
    expect(screen.getAllByTestId("sheet.close", { includeHiddenElements: true })).toHaveLength(1);
  });

  it.each([
    ["settings", "settings.screen"],
    ["new", "newThread.machine"],
  ] as const)("closes the %s sheet from its close button, back to Home", async (path, body) => {
    const ref = await renderAt(path);
    await screen.findByTestId(body);
    await fireEvent.press(screen.getByTestId("sheet.close"));
    expect(rootRoutes(ref)).toEqual(["Home"]);
  });

  it.each([
    ["Settings", "settings", "settings.screen"],
    ["New thread", "new", "newThread.machine"],
    ["Metrics", "settings/metrics", "metrics.screen"],
  ] as const)(
    "shows the %s sheet's root with its close button and no back arrow",
    async (title, path, body) => {
      if (path === "settings/metrics") {
        await renderAt("");
        await fireEvent.press(await screen.findByTestId("home.metrics"));
      } else {
        await renderAt(path);
      }
      await screen.findByTestId(body);
      expect(headerFor(title).hideBackButton).toBe(true);
      expect(screen.getByTestId("sheet.close")).toBeOnTheScreen();
    },
  );

  it("keeps the back arrow on a screen pushed inside a sheet", async () => {
    await renderAt("settings");
    await fireEvent.press(await screen.findByTestId("settings.metrics"));
    await screen.findByTestId("metrics.screen");
    expect(headerFor("Metrics").hideBackButton).toBe(false);
    expect(headerFor("Settings").hideBackButton).toBe(true);
  });

  it("opens a licence link for a package this build ships", async () => {
    await renderAt("settings/about/licences/npm/react-native/0.88.1");
    expect(await screen.findByTestId("licence.text")).toBeOnTheScreen();
  });

  it("shows a missing-licence state for an unknown package link and leads to the list", async () => {
    await renderAt("settings/about/licences/npm/react-native/0.0.0");
    expect(await screen.findByTestId("licence.missing")).toBeOnTheScreen();
    expect(screen.queryByTestId("licence.text")).toBeNull();
    await fireEvent.press(screen.getByTestId("licence.missing.list"));
    expect(await screen.findByTestId("licences.list")).toBeOnTheScreen();
  });

  it("does not show Notifications in Settings", async () => {
    await renderAt("settings");
    await screen.findByTestId("settings.screen");
    expect(screen.queryByText("Notifications")).toBeNull();
  });
});

/** Delivers a URL the way the OS does while the app runs (Linking's `url` event). */
async function openLink(path: string) {
  const handler = jest
    .mocked(Linking.addEventListener)
    .mock.calls.findLast(([type]) => type === "url")?.[1];
  expect(handler).toBeDefined();
  expect(LINKING.prefixes).toEqual(["noli-test://"]);
  await act(async () => handler!({ url: `noli-test://${path}` }));
}

function rootRoutes(ref: { getRootState(): NavigationState | undefined }): string[] | undefined {
  return ref.getRootState()?.routes.map((route) => route.name);
}

describe("a link while the app runs", () => {
  const thread = `thread/${SAMPLE.machine}/${SAMPLE.thread}`;

  it("dismisses Onboarding (full-screen modal) and opens Pair over Home", async () => {
    const ref = await renderAt("welcome");
    await screen.findByTestId("onboarding.screen");
    await openLink("pair");
    expect(rootRoutes(ref)).toEqual(["Home", "Pair"]);
    expect(await screen.findByTestId("pair.sheet")).toBeOnTheScreen();
    expect(screen.queryByTestId("onboarding.screen")).toBeNull();
  });

  it("dismisses every stacked sheet and modal, down to the pushed screens", async () => {
    const ref = await renderAt("");
    await fireEvent.press(await screen.findByTestId("home.pair"));
    await screen.findByTestId("onboarding.screen");
    await openLink("settings/machines");
    await fireEvent.press(await screen.findByTestId("machines.pair"));
    expect(rootRoutes(ref)).toEqual(["Home", "Settings", "Pair"]);
    await openLink("settings/about");
    expect(focusedPath(ref.getRootState())).toEqual(["Settings", "About"]);
    expect(rootRoutes(ref)).toEqual(["Home", "Settings"]);
  });

  it("keeps the thread under a dismissed Session sheet", async () => {
    const ref = await renderAt(thread);
    await chooseThreadMenu("session");
    await screen.findByTestId("session.sheet");
    await openLink(`${thread}/changes`);
    expect(rootRoutes(ref)).toEqual(["Home", "Thread", "Changes"]);
    expect(screen.queryByTestId("session.sheet")).toBeNull();
  });

  it("navigates inside the open Settings sheet instead of dismissing it", async () => {
    const ref = await renderAt("settings");
    await fireEvent.press(await screen.findByTestId("settings.appearance"));
    await screen.findByTestId("appearance.screen");
    await openLink("settings/about");
    expect(rootRoutes(ref)).toEqual(["Home", "Settings"]);
    const settings = ref.getRootState()?.routes.at(-1)?.state;
    expect(settings?.routes.map((route) => route.name)).toEqual([
      "SettingsHome",
      "Appearance",
      "About",
    ]);
  });

  it("pushes onto pushed screens as T3 does when nothing is presented", async () => {
    const ref = await renderAt(thread);
    await openLink(`tasks/${SAMPLE.machine}/noli`);
    expect(rootRoutes(ref)).toEqual(["Home", "Thread", "Tasks"]);
  });
});
