import type { Project } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { createStaticNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { render, screen } from "@testing-library/react-native";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  contrastFailures,
  routeSubtree,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../__render__/render-checks";
import { AppDataContext } from "../data";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";
import { STRESS_ICONS } from "../features/inbox/stress/icons";
import { storedIconCache } from "../features/projects/__fixtures__/icon-cache";
import { ProjectIconCacheContext } from "../features/projects/ProjectIcon";
import { TOUCH_TARGET } from "../ui/metrics";
import { BUNDLED_THEME, mobileColorsFor, ThemeProvider, useTheme, variantFor } from "../ui/theme";
import { ThreadHeaderActions, ThreadTitle, threadTitleWidth } from "./ThreadScreen";

/**
 * The thread header (T3's layout) as the native bar lays it
 * out: back on the leading side, the two-line title centred in the width
 * threadTitleWidth leaves it, Changes and the overflow menu trailing. At the
 * narrowest and widest supported iPhones, with a long title and counts.
 */
const PARAMS = { machine: "workstation", thread: "t1" };
const LONG_TITLE = "Noli mobile: follow T3's thread header and stop covering the title";
const PROJECT: Project = {
  id: "p0",
  name: "noli-mobile",
  is_git: true,
  path: "/src/noli-mobile",
  revision: 1,
};
/** The project's icon as the phone stored it. */
const ICONS = storedIconCache([
  { machineId: PARAMS.machine, project: PROJECT, asset: STRESS_ICONS.p0! },
]);

function header(width: number) {
  return function Header() {
    const { colors } = useTheme();
    return (
      <View
        testID="header"
        style={{
          width,
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          backgroundColor: colors.screen,
        }}
      >
        <View style={{ width: TOUCH_TARGET }} />
        <ThreadTitle
          title={LONG_TITLE}
          project={PROJECT}
          projectId={PROJECT.id}
          machine="workstation"
          branch="mobile/mobile-66-thread-header"
          maxWidth={threadTitleWidth(width)}
        />
        <ThreadHeaderActions
          params={PARAMS}
          project="noli-mobile"
          changes={12}
          activeAgents={3}
          agentNeedsAttention
          onFind={() => undefined}
        />
      </View>
    );
  };
}

const Stack = createNativeStackNavigator({
  screenOptions: { headerShown: false },
  screens: { SE: header(375), ProMax: header(440) },
});
const Navigation = createStaticNavigation(Stack);

async function renderHeader(appearance: Appearance, route: "SE" | "ProMax") {
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <AppDataContext value={idleAppData()}>
        <ThemeProvider appearance={appearance}>
          <ProjectIconCacheContext value={ICONS}>
            <Navigation
              linking={{ enabled: false, prefixes: [] }}
              initialState={{ routes: [{ name: route }] }}
            />
          </ProjectIconCacheContext>
        </ThemeProvider>
      </AppDataContext>
    </SafeAreaProvider>,
  );
  await screen.findByTestId("header");
  await screen.findByTestId("thread.projectIcon.image");
  return routeSubtree(screen.toJSON(), "header");
}

afterEach(() => setDevice());

describe.each(["light", "dark"] as Appearance[])("thread header, Evergruv %s", (appearance) => {
  it.each([
    ["iPhone SE", "SE", 1],
    ["iPhone 17 Pro Max", "ProMax", 1],
    ["iPhone SE at large Dynamic Type", "SE", 2],
  ] as const)("%s", async (_name, route, fontScale) => {
    setDevice(fontScale);
    const tree = await renderHeader(appearance, route);
    const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
    expect(contrastFailures(tree, screenColour)).toEqual([]);
    expect(stable(tree)).toMatchSnapshot();
  });
});

describe("thread header layout", () => {
  it("leaves the centred title clear of the back button and both actions", () => {
    for (const width of [375, 393, 440]) {
      const side = (width - threadTitleWidth(width)) / 2;
      // Margin plus the wider (trailing) side: Changes and the overflow button.
      expect(side).toBeGreaterThanOrEqual(16 + 2 * TOUCH_TARGET);
    }
  });

  it("keeps both counts visible and named: changed files and running agents", async () => {
    await renderHeader("dark", "SE");
    expect(screen.getByTestId("thread.changes").props.accessibilityLabel).toBe("Changes, 12");
    expect(screen.getByTestId("thread.moreButton").props.accessibilityLabel).toBe(
      "More, 3 agents running, needs attention",
    );
    const menu = screen.getByTestId("thread.more");
    expect((menu.props.actions as { id: string; subtitle?: string }[]).map((a) => a.id)).toEqual([
      "find",
      "terminal",
      "agents",
      "session",
    ]);
  });
});
