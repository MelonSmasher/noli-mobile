import { HeaderHeightContext } from "@react-navigation/elements";
import { createStaticNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";
import { Keyboard, Platform, StyleSheet, TextInput } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { BrandClockProvider } from "../../brand";
import { AppDataContext, type AppData } from "../../data";
import { ICONS } from "../../ui/Icon";
import { SPACE } from "../../ui/metrics";
import { ThemeProvider } from "../../ui/theme";
import { storedIconCache } from "../projects/__fixtures__/icon-cache";
import { ProjectIconCacheContext } from "../projects/ProjectIcon";
import { machine, NOW, project, thread } from "./__fixtures__/threads";
import {
  filterButtonLabel,
  filterMenuItems,
  HomeFilterButton,
  HomeSearchToolbar,
  UNLISTED_CHOICE,
} from "./FilterMenu";
import { homeControls, SETTLED_FIRST_PAGE, SETTLED_PAGE } from "./home-controls";
import { InboxList } from "./InboxScreen";
import { projectGroupKey, type MachineInbox } from "./model/inbox";
import type { Project } from "@melonsmasher/noli-contracts";
import { STRESS_ICONS } from "./stress/icons";

// Home's header is transparent on iOS 26+ (Liquid Glass); decided per test.
// A live getter: the factory runs once, at the first import.
let mockLiquidGlass = true;
jest.mock("../../ui/GlassCapsule", () =>
  Object.defineProperty(
    { ...jest.requireActual<object>("../../ui/GlassCapsule") },
    "LIQUID_GLASS",
    { get: () => mockLiquidGlass, enumerable: true },
  ),
);

// LegendList mounts rows only after native layout; render header, rows and
// empty state, and keep the scroll props the screen passed.
let mockListProps: {
  keyboardShouldPersistTaps?: string;
  automaticallyAdjustKeyboardInsets?: boolean;
} = {};
jest.mock("@legendapp/list/react-native", () => {
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    LegendList: <T,>(props: {
      data: readonly T[];
      keyExtractor: (item: T) => string;
      renderItem: (info: { item: T; index: number }) => ReactElement;
      ListHeaderComponent?: ReactElement | null;
      ListEmptyComponent?: ReactElement | null;
      keyboardShouldPersistTaps?: string;
      automaticallyAdjustKeyboardInsets?: boolean;
    }) => {
      mockListProps = props;
      return (
        <MockView>
          {props.ListHeaderComponent}
          {props.data.length === 0 ? props.ListEmptyComponent : null}
          {props.data.map((item, index) => (
            <MockView key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</MockView>
          ))}
        </MockView>
      );
    },
  };
});

const HEADER = 116;

async function unpairedHome() {
  // Rendering never calls the data layer; actions would.
  const data = {} as AppData;
  // The header's real height reaches the screen as Home's native bar gives it.
  const Home = () => (
    <HeaderHeightContext.Provider value={HEADER}>
      <InboxList visible servers={[]} machines={[]} onRefresh={async () => undefined} />
    </HeaderHeightContext.Provider>
  );
  const Navigation = createStaticNavigation(
    createNativeStackNavigator({
      screens: { Home: { screen: Home, options: { headerShown: false } } },
    }),
  );
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="dark">
        <AppDataContext.Provider value={data}>
          <Navigation />
        </AppDataContext.Provider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  const body = await screen.findByTestId("home.screen");
  return StyleSheet.flatten(body.props.style) as { paddingTop?: number };
}

describe("the unpaired Home under the header", () => {
  it("starts below a transparent (Liquid Glass) header by its real height", async () => {
    mockLiquidGlass = true;
    expect((await unpairedHome()).paddingTop).toBe(HEADER + SPACE.xl);
    expect(screen.getByTestId("home.empty")).toBeOnTheScreen();
  });

  it("adds nothing under an opaque header, which already sits above the content", async () => {
    mockLiquidGlass = false;
    expect((await unpairedHome()).paddingTop).toBe(SPACE.xl);
  });
});

function serversOf(machines: readonly MachineInbox[]) {
  return machines.map((entry) => ({
    machineId: entry.machineId,
    label: entry.label,
    online: entry.online,
    connection: { state: entry.online ? "connected" : (entry.connecting ?? "offline") },
    cachedAtMs: entry.savedMs,
  }));
}

/** The system glyph an icon button draws (its SymbolView's `name`). */
function glyph(testID: string): unknown {
  type Node = { props: Record<string, unknown>; children: readonly (Node | string)[] };
  const find = (node: Node): unknown => {
    if (typeof node.props.name === "string") return node.props.name;
    for (const child of node.children) {
      if (typeof child === "string") continue;
      const name = find(child);
      if (name !== undefined) return name;
    }
    return undefined;
  };
  return find(screen.getByTestId(testID) as unknown as Node);
}
const platformGlyph = (icon: { ios: string; android: string }) =>
  Platform.OS === "ios" ? icon.ios : icon.android;

/**
 * Home's list with its filter button, as the navigator lays them out: in
 * the header on iOS; on Android the list's own search toolbar holds it.
 */
async function renderHome(
  machines: readonly MachineInbox[],
  icons = storedIconCache([]),
): Promise<(next: readonly MachineInbox[]) => Promise<void>> {
  let setMachines: (next: readonly MachineInbox[]) => void = () => undefined;
  const Home = () => {
    const [current, set] = useState(machines);
    setMachines = set;
    return (
      <>
        {Platform.OS === "ios" ? <HomeFilterButton /> : null}
        <InboxList
          visible
          servers={serversOf(current)}
          machines={current}
          onRefresh={async () => undefined}
        />
      </>
    );
  };
  const Navigation = createStaticNavigation(
    createNativeStackNavigator({
      screens: { Home: { screen: Home, options: { headerShown: false } } },
    }),
  );
  await render(
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance="dark">
          <BrandClockProvider reducedMotion>
            <AppDataContext.Provider value={{} as AppData}>
              <ProjectIconCacheContext value={icons}>
                <Navigation />
              </ProjectIconCacheContext>
            </AppDataContext.Provider>
          </BrandClockProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>,
  );
  await screen.findByTestId("home.screen");
  return (next) => act(async () => setMachines(next));
}

const rowID = (machineId: string, threadId: string) =>
  `inbox.row.${JSON.stringify([machineId, threadId])}`;

beforeEach(() => {
  homeControls.reset();
  jest.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => jest.restoreAllMocks());

describe("no matching threads", () => {
  it("clears the query and the filters, and puts the search keyboard away", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    homeControls.setFilters({ search: "zzzz" });
    await renderHome([machine("m", [thread("t1", { title: "Pairing" })])]);
    expect(screen.getByTestId("home.noMatches")).toBeOnTheScreen();
    // Only the query is active: the action says what it clears.
    expect(screen.getByText("Clear search")).toBeOnTheScreen();
    // The search keyboard is up: the first tap on the action must act, not
    // only dismiss the keyboard (the list is the scroll view holding both),
    // and the list's end rises with the keyboard.
    expect(mockListProps.keyboardShouldPersistTaps).toBe("handled");
    expect(mockListProps.automaticallyAdjustKeyboardInsets).toBe(true);
    await fireEvent.press(screen.getByTestId("home.clearFilters"));
    expect(screen.queryByTestId("home.noMatches")).toBeNull();
    expect(screen.getByText("Pairing")).toBeOnTheScreen();
    // The field shows the query, so it empties; its keyboard goes down.
    expect(homeControls.get().filters.search).toBe("");
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});

describe("the inbox list in a form sheet", () => {
  // The inbox stress route is a form sheet under Settings. On iOS 26+
  // react-native-screens sizes a sheet's scroll view by its siblings, taking
  // the first as a header; a flattened wrapper made the list the second child
  // and shrank it out of sight in the iOS simulator.
  it("keeps its wrapper a native view, so the list is the wrapper's own child", async () => {
    await renderHome([machine("m", [thread("t1", { title: "Pairing" })])]);
    const wrapper = screen.getByTestId("home.screen");
    expect(wrapper.props.collapsable).toBe(false);
    expect(screen.getByText("Pairing")).toBeOnTheScreen();
  });
});

type MenuAction = {
  id: string;
  title: string;
  subtitle?: string;
  state?: string;
  subactions?: MenuAction[];
};

describe("the header filter menu (T3 home-list-filter-menu)", () => {
  // One repository on both machines: the project filter groups its checkouts.
  const noli = project("p-noli", "noli", {
    repository: { key: "git.example/team/noli" } as Project["repository"],
  });
  const dot = project("p-dot", "dotfiles");
  const MACHINES = [
    machine(
      "m-work",
      [
        thread("t1", { title: "Pairing" }),
        thread("t2", { title: "Dotfiles", project_id: "p-dot" }),
      ],
      { label: "Workstation", projects: [noli, dot] },
    ),
    machine("m-laptop", [thread("t3", { title: "Laptop work" })], {
      label: "Laptop",
      projects: [noli],
    }),
  ];

  it("offers Machine, Project and Status submenus, each checking its choice", async () => {
    await renderHome(MACHINES);
    const actions = screen.getByTestId("home.filterMenu").props.actions as MenuAction[];
    expect(actions.map((action) => action.title)).toEqual(["Machine", "Project", "Status"]);
    const [machines, projects, statuses] = actions.map(
      (action) => action.subactions?.map((entry) => [entry.title, entry.state]) ?? [],
    );
    expect(machines).toEqual([
      ["All machines", "on"],
      ["Workstation", "off"],
      ["Laptop", "off"],
    ]);
    expect(projects).toEqual([
      ["All projects", "on"],
      ["dotfiles", "off"],
      ["noli", "off"],
    ]);
    expect(statuses).toEqual([
      ["Any status", "on"],
      ["Working", "off"],
      ["Needs you", "off"],
      ["Unread", "off"],
    ]);
    expect(screen.getByTestId("home.filter").props.accessibilityLabel).toBe("Filter");
    expect(glyph("home.filter")).toBe(platformGlyph(ICONS.filter));
  });

  it("filters by a submenu choice, fills its glyph and checks the choice", async () => {
    const icons = storedIconCache([
      { machineId: "m-work", project: noli, asset: STRESS_ICONS.p0! },
    ]);
    await renderHome(MACHINES, icons);
    await act(async () => {
      fireEvent(screen.getByTestId("home.filterMenu"), "pressAction", {
        nativeEvent: { event: `project:${projectGroupKey("m-work", noli)}` },
      });
    });
    expect(homeControls.get().filters.project).toBe(projectGroupKey("m-work", noli));
    expect(screen.getByText("Pairing")).toBeOnTheScreen();
    expect(screen.queryByText("Dotfiles")).toBeNull();
    // The noli repository's threads on both machines stay (one project across machines).
    expect(screen.getByText("Laptop work")).toBeOnTheScreen();
    const button = screen.getByTestId("home.filter");
    // The spoken label names the filter; the glyph fills (T3 HomeHeader 74-76).
    expect(button.props.accessibilityLabel).toBe("Filter: Project noli");
    expect(glyph("home.filter")).toBe(platformGlyph(ICONS.filterActive));
    // iOS drops a submenu's subtitle, so its title names the choice.
    const project = (screen.getByTestId("home.filterMenu").props.actions as MenuAction[])[1]!;
    expect(project.title).toBe("Project: noli");
    expect(project.subactions?.find((entry) => entry.title === "noli")?.state).toBe("on");
    // The row keeps its stored project icon.
    expect(await screen.findByTestId(`${rowID("m-work", "t1")}.project.image`)).toBeOnTheScreen();
  });

  it("resets the project when the machine changes, whose projects the menu then lists", async () => {
    await renderHome(MACHINES);
    homeControls.setFilters({ project: projectGroupKey("m-work", dot) });
    await act(async () => {
      fireEvent(screen.getByTestId("home.filterMenu"), "pressAction", {
        nativeEvent: { event: "machine:m-laptop" },
      });
    });
    expect(homeControls.get().filters).toMatchObject({ machineId: "m-laptop", project: null });
    expect(screen.getByText("Laptop work")).toBeOnTheScreen();
    expect(screen.queryByText("Pairing")).toBeNull();
    const projects = (screen.getByTestId("home.filterMenu").props.actions as MenuAction[])[1]!;
    expect(projects.subactions?.map((entry) => entry.title)).toEqual(["All projects", "noli"]);
  });

  it("still names a chosen project after its last thread goes", () => {
    // The project's last thread was archived: the menu no longer lists it,
    // but the filter is still on and must not read as plain "Filter".
    const options = {
      machines: [{ machineId: "m", label: "Studio" }],
      projects: [],
      hasProjectless: false,
    };
    const filters = { ...homeControls.get().filters, project: projectGroupKey("m-work", dot) };
    expect(filterButtonLabel(options, filters)).toBe(`Filter: Project ${UNLISTED_CHOICE}`);
    expect(filterMenuItems(options, filters)[1]!.title).toBe(`Project: ${UNLISTED_CHOICE}`);
    const gone = { ...filters, project: null, machineId: "m-gone" };
    expect(filterButtonLabel(options, gone)).toBe(`Filter: Machine ${UNLISTED_CHOICE}`);
  });

  it("keeps the choices when a submenu's own id arrives, which is never a choice", async () => {
    homeControls.setFilters({ status: "needsYou" });
    await renderHome(MACHINES);
    for (const event of ["menu:machine", "menu:project", "menu:status"]) {
      await act(async () => {
        fireEvent(screen.getByTestId("home.filterMenu"), "pressAction", { nativeEvent: { event } });
      });
    }
    expect(homeControls.get().filters).toMatchObject({
      machineId: null,
      project: null,
      status: "needsYou",
    });
    const status = (screen.getByTestId("home.filterMenu").props.actions as MenuAction[])[2]!;
    expect(status.title).toBe("Status: Needs you");
  });
});

describe("Android Home's search toolbar (T3 ThreadListToolbar)", () => {
  it("puts the cursor in the search field on ⌘F / Ctrl+F", async () => {
    const focus = jest.spyOn(TextInput.prototype, "focus").mockImplementation(() => undefined);
    await render(
      <ThemeProvider appearance="dark">
        <HomeSearchToolbar />
      </ThemeProvider>,
    );
    homeControls.requestSearchFocus();
    expect(focus).toHaveBeenCalledTimes(1);
    focus.mockRestore();
  });

  it("keeps the filter menu beside the search field, so both apply at once", async () => {
    homeControls.publishOptions({
      machines: [{ machineId: "m", label: "Studio" }],
      projects: [],
      hasProjectless: false,
    });
    await render(
      <ThemeProvider appearance="dark">
        <HomeSearchToolbar />
      </ThemeProvider>,
    );
    await fireEvent.changeText(screen.getByTestId("home.search"), "pair");
    await act(async () => {
      fireEvent(screen.getByTestId("home.filterMenu"), "pressAction", {
        nativeEvent: { event: "machine:m" },
      });
    });
    // Choosing a filter mid-search keeps the query, and the field shows it.
    expect(homeControls.get().filters).toMatchObject({ search: "pair", machineId: "m" });
    expect(screen.getByTestId("home.search").props.value).toBe("pair");
    expect(screen.getByTestId("home.filter").props.accessibilityLabel).toBe(
      "Filter: Machine Studio",
    );
  });
});

describe("rows (T3 ThreadListV2Row)", () => {
  it("shows one status on line 1 instead of chips: attention, a proposal, a requested finish", async () => {
    const proposal = {
      request_id: "r",
      title: "Split",
      problem: "p",
      requested_ms: NOW,
      binding_id: "b",
      generation: 1,
      session_id: "s",
    };
    await renderHome([
      machine(
        "m",
        [
          thread("t1", { title: "Asks", activity: "running", needs_attention: true }),
          thread("t2", { title: "Proposes", pending_thread_open: proposal }),
          thread("t3", { title: "Finishing", pending_finish: { ...proposal, action: "settle" } }),
        ],
        { draftThreadIds: new Set(["t1"]) },
      ),
    ]);
    const row = (id: string) => within(screen.getByTestId(rowID("m", id)));
    expect(row("t1").getByText("Needs attention")).toBeOnTheScreen();
    // Attention outranks the activity's label; the glyph still shows the run.
    expect(row("t1").queryByText("Working")).toBeNull();
    expect(row("t1").getByTestId("inbox.row.draft")).toBeOnTheScreen();
    expect(row("t2").getByText("Proposes a thread")).toBeOnTheScreen();
    expect(row("t3").getByText("Agent requested settle")).toBeOnTheScreen();
    // No chips: the old Draft, Proposal and finish pills are gone.
    expect(screen.queryByText("Draft")).toBeNull();
    expect(screen.queryByText("Proposal")).toBeNull();
  });

  const one = [machine("m", [thread("t1", { title: "Pairing" })], { label: "Workstation" })];

  it("leaves the machine off line 3 with one machine paired", async () => {
    await renderHome(one);
    const row = within(screen.getByTestId(rowID("m", "t1")));
    expect(row.getByText("⎇ noli/t1")).toBeOnTheScreen();
    expect(row.queryByText(/Workstation/)).toBeNull();
  });

  it("names the machine on line 3 with more than one paired (T3 environmentLabel)", async () => {
    await renderHome([...one, machine("m2", [], { label: "Laptop" })]);
    expect(
      within(screen.getByTestId(rowID("m", "t1"))).getByText("⎇ noli/t1 · Workstation"),
    ).toBeOnTheScreen();
  });

  it("lays shelf rows out slim: one line, the title and its time", async () => {
    homeControls.update((state) => ({ ...state, settledCollapsed: false }));
    await renderHome([
      machine("m", [
        thread("t1", {
          title: "Merged cleanup",
          settlement: { settled: true, kept_active: false, auto_settle_disabled: false },
          last_activity_ms: NOW - 2 * 3_600_000,
        }),
      ]),
    ]);
    const row = within(screen.getByTestId(rowID("m", "t1")));
    expect(row.getByText("Merged cleanup")).toBeOnTheScreen();
    expect(row.getByText("2h")).toBeOnTheScreen();
    // No project line and no branch line.
    expect(row.queryByText("noli")).toBeNull();
    expect(row.queryByText(/noli\/t1/)).toBeNull();
  });
});

describe("a machine that isn't connected", () => {
  const rows = [thread("t1", { title: "Pairing", activity: "running" })];
  const reconnecting = machine("m", rows, {
    label: "workstation",
    online: false,
    connecting: "reconnecting",
    source: "cache",
    savedMs: NOW - 60_000,
  });
  const offline = { ...reconnecting, connecting: null };
  const connected = { ...reconnecting, online: true, connecting: null, source: "live" as const };

  it("says nothing above the list, while reconnecting or offline", async () => {
    const update = await renderHome([
      reconnecting,
      machine("m2", [thread("t2")], { label: "build-host", online: false, savedMs: NOW - 60_000 }),
    ]);
    for (const step of [
      () => Promise.resolve(),
      () =>
        update([offline, machine("m2", [thread("t2")], { label: "build-host", online: false })]),
    ]) {
      await step();
      expect(screen.queryByText(/is offline/)).toBeNull();
      expect(screen.queryByText(/showing saved threads/)).toBeNull();
      expect(screen.queryByText(/Last updated/)).toBeNull();
      expect(screen.queryAllByTestId(/^inbox\.offline\./)).toEqual([]);
    }
  });

  it("shows on its rows once: reconnecting, then cloud-off, then nothing once connected", async () => {
    const update = await renderHome([reconnecting]);
    const row = () => within(screen.getByTestId(rowID("m", "t1")));
    const label = () => screen.getByTestId(rowID("m", "t1")).props.accessibilityLabel as string;
    expect(row().getByTestId("inbox.row.connecting")).toBeOnTheScreen();
    expect(row().queryByTestId("inbox.row.offline")).toBeNull();
    // Shown, not told: no state text on the row, and its last activity isn't shown as current.
    expect(row().queryByText(/Reconnecting|Offline|Working/)).toBeNull();
    expect(label()).toContain("workstation, reconnecting");

    await update([offline]);
    expect(row().getByTestId("inbox.row.offline")).toBeOnTheScreen();
    expect(row().queryByTestId("inbox.row.connecting")).toBeNull();
    expect(row().queryByText(/Reconnecting|Offline|Working/)).toBeNull();
    expect(label()).toContain("workstation, offline");
    expect(label()).not.toContain("reconnecting");

    await update([connected]);
    expect(row().queryByTestId("inbox.row.offline")).toBeNull();
    expect(row().queryByTestId("inbox.row.connecting")).toBeNull();
    expect(row().getByText("Working")).toBeOnTheScreen();
    expect(label()).not.toMatch(/offline|reconnecting/);
  });

  it("speaks a first connection as connecting", async () => {
    await renderHome([{ ...reconnecting, connecting: "connecting" }]);
    const row = screen.getByTestId(rowID("m", "t1"));
    expect(within(row).getByTestId("inbox.row.connecting")).toBeOnTheScreen();
    expect(row.props.accessibilityLabel).toContain("workstation, connecting");
  });
});

describe("the settled shelf (T3 ThreadListV2ShowMoreRow)", () => {
  const settled = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      thread(`s${index}`, {
        title: `Settled ${index}`,
        settlement: { settled: true, kept_active: false, auto_settle_disabled: false },
        last_activity_ms: NOW - (index + 1) * 60_000,
      }),
    );

  it("names its count only while collapsed", async () => {
    await renderHome([machine("m", settled(3))]);
    expect(screen.getByText("Settled (3)")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("inbox.shelf.settled"));
    expect(screen.getByText("Settled")).toBeOnTheScreen();
    expect(screen.queryByText("Settled (3)")).toBeNull();
    expect(screen.getByTestId("inbox.shelf.settled").props.accessibilityLabel).toBe("Settled (3)");
  });

  it("shows the newest page, then a page more per Show more, until none are hidden", async () => {
    const total = SETTLED_FIRST_PAGE + SETTLED_PAGE + 2;
    homeControls.update((state) => ({ ...state, settledCollapsed: false }));
    await renderHome([machine("m", settled(total))]);
    expect(screen.getByText(`Settled ${SETTLED_FIRST_PAGE - 1}`)).toBeOnTheScreen();
    expect(screen.queryByText(`Settled ${SETTLED_FIRST_PAGE}`)).toBeNull();
    expect(
      screen.getByText(`Show more (${total - SETTLED_FIRST_PAGE} settled hidden)`),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("inbox.settled.more").props.accessibilityLabel).toBe(
      `Show ${SETTLED_PAGE} more settled threads`,
    );
    await fireEvent.press(screen.getByTestId("inbox.settled.more"));
    expect(screen.getByText(`Settled ${SETTLED_FIRST_PAGE + SETTLED_PAGE - 1}`)).toBeOnTheScreen();
    expect(screen.getByText("Show more (2 settled hidden)")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("inbox.settled.more"));
    expect(screen.getByText(`Settled ${total - 1}`)).toBeOnTheScreen();
    expect(screen.queryByTestId("inbox.settled.more")).toBeNull();
  });

  it("starts at the first page again when the search changes", async () => {
    homeControls.update((state) => ({ ...state, settledCollapsed: false }));
    await renderHome([machine("m", settled(SETTLED_FIRST_PAGE + 5))]);
    await fireEvent.press(screen.getByTestId("inbox.settled.more"));
    expect(screen.queryByTestId("inbox.settled.more")).toBeNull();
    await act(async () => homeControls.setFilters({ search: "Settled" }));
    expect(screen.getByText("Show more (5 settled hidden)")).toBeOnTheScreen();
  });
});
