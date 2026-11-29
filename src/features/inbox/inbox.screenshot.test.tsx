import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { createStaticNavigation, DarkTheme, DefaultTheme } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { JsonElement } from "test-renderer";

import {
  contrastFailures,
  DEVICE,
  routeSubtree,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
import { BrandClockProvider } from "../../brand";
import { AppDataContext, type AppData } from "../../data";
import { BUNDLED_THEME, mobileColorsFor, ThemeProvider, variantFor } from "../../ui/theme";
import { approvalView, ISSUE, SUBJECT } from "../tasks/__fixtures__/forge";
import { ForgeApprovalsBanner } from "../tasks/ForgeApprovalsBanner";
import type { PendingApproval } from "../tasks/model/approvals";
import { machine, NOW, project, thread } from "./__fixtures__/threads";
import { storedIconCache } from "../projects/__fixtures__/icon-cache";
import { ProjectIconCacheContext } from "../projects/ProjectIcon";
import { homeControls } from "./home-controls";
import {
  homeItems,
  homeItemsEqual,
  InboxList,
  type InboxListProps,
  type InboxServer,
} from "./InboxScreen";
import { buildInbox, NO_FILTERS, type MachineInbox } from "./model/inbox";
import { InboxOverlays } from "./model/overlays";
import { ThreadOrder } from "./model/thread-order";
import { STRESS_ICONS } from "./stress/icons";

/** Gesture Handler numbers its handlers per process; the tags depend on test order. */
function withoutHandlerTags(node: JsonElement): JsonElement {
  const { handlerTags: _tags, ...props } = node.props;
  return {
    ...node,
    props,
    children: (node.children ?? []).map((child) =>
      typeof child === "string" ? child : withoutHandlerTags(child),
    ),
  };
}

const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

/** The screen colour under the navigator, as ThemedNavigation sets it in the app. */
function navigationTheme(appearance: Appearance) {
  const base = appearance === "dark" ? DarkTheme : DefaultTheme;
  return { ...base, colors: { ...base.colors, background: screenColour(appearance) } };
}
// LegendList mounts rows only after native layout; render header, rows and empty state.
jest.mock("@legendapp/list/react-native", () => {
  const { View: RNView } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    LegendList: <T,>(props: {
      data: readonly T[];
      keyExtractor: (item: T) => string;
      renderItem: (info: { item: T; index: number }) => ReactElement;
      ListHeaderComponent?: ReactElement | null;
      ListEmptyComponent?: ReactElement | null;
      testID?: string;
    }) => (
      <RNView testID={props.testID}>
        {props.ListHeaderComponent}
        {props.data.length === 0 ? props.ListEmptyComponent : null}
        {props.data.map((item, index) => (
          <RNView key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</RNView>
        ))}
      </RNView>
    ),
  };
});

// Home's forge-approval banner over the approvals its hook
// reads from each machine's server info; decided per test.
let mockPending: readonly PendingApproval[] = [];
jest.mock("../tasks/approvals-hooks", () => ({ usePendingApprovals: () => mockPending }));

function pending(operation: string): PendingApproval {
  const view = approvalView(
    { kind: "issue", mutation: { action: "comment", body: "Ship it" } },
    ISSUE,
    "low_impact",
  );
  return {
    machineId: "m-work",
    subject: SUBJECT,
    view: {
      ...view,
      approval: {
        ...view.approval,
        binding: { ...view.approval.binding, operation_id: operation },
      },
    },
    createdMs: NOW - 60_000,
  };
}

const SETTLED = { settled: true, kept_active: false, auto_settle_disabled: false };
const PROPOSAL = {
  request_id: "r1",
  title: "Split the pairing retry",
  problem: "The retry path deserves its own thread",
  requested_ms: NOW - 120_000,
  binding_id: "b",
  generation: 1,
  session_id: "s",
};

/** Two live machines sharing a thread id, one offline machine with cached rows. */
const MACHINES: MachineInbox[] = [
  machine(
    "m-work",
    [
      thread("t1", {
        title: "Fix pairing timeout",
        activity: "running",
        active_agent_count: 2,
        unread: true,
      }),
      thread("t2", {
        title: "Inbox rows",
        activity: "needs_input",
        waiting_agent_count: 1,
        needs_attention: true,
        attention_reason: "Asked a question",
      }),
      thread("t3", {
        title: "Proposal source",
        pending_thread_open: PROPOSAL,
        changes: [
          {
            base_branch: "main",
            draft: false,
            forge: "gitlab",
            head_branch: "noli/t3",
            host: "git.example",
            link: "branch",
            number: 12,
            repository: "team/noli",
            state: "open",
            synced_ms: NOW,
            title: "t3",
            url: "https://git.example/team/noli/-/merge_requests/12",
            checks: "passing",
          },
        ],
      }),
      thread("t4", { title: "Snoozed docs", snoozed_until_ms: NOW + 3 * 3_600_000 }),
      thread("t5", {
        title: "Merged cleanup",
        settlement: SETTLED,
        last_activity_ms: NOW - 86_400_000,
      }),
    ],
    { label: "Workstation", draftThreadIds: new Set(["t2"]) },
  ),
  machine(
    "m-laptop",
    [
      thread("t1", {
        title: "Same id, other machine",
        activity: "failed",
        unread: true,
        project_id: "p-dot",
      }),
      thread("t6", { title: "Waiting on CI", activity: "waiting", project_id: null }),
      thread("t7", {
        title: "Finishing up",
        activity: "settling",
        pending_finish: { ...PROPOSAL, action: "settle" },
      }),
    ],
    { label: "Laptop", projects: [project("p-noli", "noli"), project("p-dot", "dotfiles")] },
  ),
  machine(
    "m-build",
    [thread("t8", { title: "Cached while offline", last_activity_ms: NOW - 7_200_000 })],
    {
      label: "Build box",
      online: false,
      source: "cache",
      savedMs: NOW - 3_600_000,
    },
  ),
];

function serversOf(machines: readonly MachineInbox[]): InboxServer[] {
  return machines.map((entry) => ({
    machineId: entry.machineId,
    label: entry.label,
    online: entry.online,
    connection: { state: entry.online ? "connected" : (entry.connecting ?? "offline") },
    cachedAtMs: entry.savedMs,
  }));
}

/**
 * Stored project icons: noli has one on the workstation and
 * on the offline build box (shown from the store), none on the laptop;
 * dotfiles has none. The rest show the two-letter fallback.
 */
function iconCache(machines: readonly MachineInbox[]) {
  const withIcon = new Set(["m-work", "m-build"]);
  return storedIconCache(
    machines.flatMap((entry) =>
      entry.projects.map((item) => ({
        machineId: entry.machineId,
        project: item,
        asset: item.id === "p-noli" && withIcon.has(entry.machineId) ? STRESS_ICONS.p0! : null,
      })),
    ),
  );
}

let props: InboxListProps;
const Body = () => <InboxList {...props} />;
const Nav = createStaticNavigation(
  createNativeStackNavigator({
    screens: { Home: { screen: Body, options: { headerShown: false } } },
  }),
);

async function renderInbox(
  appearance: Appearance,
  machines: readonly MachineInbox[],
  banner?: ReactElement,
) {
  props = {
    visible: true,
    servers: serversOf(machines),
    machines,
    banner,
    onRefresh: () => Promise.resolve(),
  };
  await render(
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <BrandClockProvider reducedMotion>
            {/* Rendering never calls the data layer; actions would. */}
            <AppDataContext.Provider value={{} as AppData}>
              <ProjectIconCacheContext value={iconCache(machines)}>
                <Nav theme={navigationTheme(appearance)} />
              </ProjectIconCacheContext>
            </AppDataContext.Provider>
          </BrandClockProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>,
  );
  await screen.findByTestId("home.screen");
  // Stored icons load once per machine, off the render.
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  const tree = screen.toJSON();
  expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
  return withoutHandlerTags(stable(routeSubtree(tree, "home.screen")));
}

beforeEach(() => {
  mockPending = [];
  setDevice();
  jest.spyOn(Date, "now").mockReturnValue(NOW);
  homeControls.reset();
});
afterEach(() => jest.restoreAllMocks());

describe.each(["light", "dark"] as Appearance[])(
  `inbox on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it("merges three machines with every status, chips, an offline machine and collapsed shelves", async () => {
      mockPending = [pending("op-1"), pending("op-2")];
      const tree = await renderInbox(appearance, MACHINES, <ForgeApprovalsBanner />);
      expect(screen.getByText("Same id, other machine")).toBeOnTheScreen();
      expect(screen.getByText("Fix pairing timeout")).toBeOnTheScreen();
      // Icons where the store has them, the two-letter fallback elsewhere.
      const icon = (machineId: string, threadId: string) =>
        screen.queryByTestId(`inbox.row.${JSON.stringify([machineId, threadId])}.project.image`);
      expect(icon("m-work", "t1")).toBeOnTheScreen();
      expect(icon("m-build", "t8")).toBeOnTheScreen();
      expect(icon("m-laptop", "t1")).toBeNull();
      // The offline machine shows on its row alone; nothing about it above the list.
      expect(screen.getByTestId("inbox.row.offline")).toBeOnTheScreen();
      expect(screen.queryByText(/is offline|Last updated/)).toBeNull();
      expect(screen.getByText("2 forge writes are waiting for approval")).toBeOnTheScreen();
      expect(tree).toMatchSnapshot();
    });

    it("expands Snoozed and Settled", async () => {
      homeControls.update((state) => ({
        ...state,
        snoozedCollapsed: false,
        settledCollapsed: false,
      }));
      const tree = await renderInbox(appearance, MACHINES);
      expect(screen.getByText("Snoozed docs")).toBeOnTheScreen();
      expect(screen.getByText("Merged cleanup")).toBeOnTheScreen();
      expect(tree).toMatchSnapshot();
    });

    it("pages a long settled shelf behind Show more", async () => {
      homeControls.update((state) => ({ ...state, settledCollapsed: false }));
      const settled = Array.from({ length: 14 }, (_, index) =>
        thread(`s${index}`, {
          title: `Settled ${index + 1}`,
          settlement: SETTLED,
          last_activity_ms: NOW - (index + 1) * 3_600_000,
        }),
      );
      const tree = await renderInbox(appearance, [
        machine("m-work", [MACHINES[0]!.threads[0]!, ...settled], { label: "Workstation" }),
      ]);
      expect(screen.getByText("Show more (4 settled hidden)")).toBeOnTheScreen();
      expect(tree).toMatchSnapshot();
    });

    it("searches across machines from the cache", async () => {
      homeControls.setFilters({ search: "cached" });
      const tree = await renderInbox(appearance, MACHINES);
      expect(screen.getByText("Cached while offline")).toBeOnTheScreen();
      expect(screen.queryByText("Fix pairing timeout")).toBeNull();
      expect(tree).toMatchSnapshot();
    });

    it("filters to one machine", async () => {
      homeControls.setFilters({ machineId: "m-laptop" });
      const tree = await renderInbox(appearance, MACHINES);
      expect(screen.getByText("Waiting on CI")).toBeOnTheScreen();
      expect(screen.queryByText("Inbox rows")).toBeNull();
      expect(tree).toMatchSnapshot();
    });

    it("says when nothing matches", async () => {
      homeControls.setFilters({ search: "zzzz" });
      const tree = await renderInbox(appearance, MACHINES);
      expect(screen.getByTestId("home.noMatches")).toBeOnTheScreen();
      expect(tree).toMatchSnapshot();
    });

    it("shows cached rows with cloud-off when every machine is offline", async () => {
      const offline = MACHINES.map((entry) => ({
        ...entry,
        online: false,
        source: "cache" as const,
        savedMs: NOW - 600_000,
      }));
      const tree = await renderInbox(appearance, offline);
      expect(screen.getAllByTestId("inbox.row.offline").length).toBeGreaterThan(0);
      expect(screen.queryByText(/is offline|Last updated/)).toBeNull();
      expect(tree).toMatchSnapshot();
    });

    it("shows reconnecting machines on their rows with the braille spinner", async () => {
      const reconnecting = MACHINES.map((entry) =>
        entry.machineId === "m-build"
          ? entry
          : {
              ...entry,
              online: false,
              connecting: "reconnecting" as const,
              source: "cache" as const,
              savedMs: NOW - 60_000,
            },
      );
      const tree = await renderInbox(appearance, reconnecting);
      expect(screen.getAllByTestId("inbox.row.connecting").length).toBeGreaterThan(0);
      expect(screen.getAllByTestId("inbox.row.offline")).toHaveLength(1);
      expect(screen.queryByText(/is offline|Last updated|Reconnecting/)).toBeNull();
      expect(tree).toMatchSnapshot();
    });
  },
);

it("re-renders only rows whose clock text changed on a tick (itemsAreEqual)", () => {
  const order = new ThreadOrder();
  const overlays = new InboxOverlays();
  // MACHINES' live rows all show a status; an idle one shows its age.
  const machines = [...MACHINES, machine("m-idle", [thread("t9", { title: "Idle" })])];
  const at = (now: number) =>
    homeItems(
      buildInbox(machines, overlays, order, NO_FILTERS, now),
      { collapsed: { snoozed: true, settled: true }, settledLimit: 10, showMachine: true },
      now,
    );
  const base = at(NOW);
  const equalAt = (now: number) =>
    base.filter((item, index) => homeItemsEqual(item, at(now)[index]!)).length;
  expect(equalAt(NOW + 30_000)).toBe(base.length);
  // A minute later the "1m" rows read "2m"; working rows and headers keep their identity.
  const later = equalAt(NOW + 60_000);
  expect(later).toBeLessThan(base.length);
  expect(later).toBeGreaterThan(0);
});
