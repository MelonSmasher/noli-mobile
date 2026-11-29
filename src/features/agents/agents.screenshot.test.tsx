import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { getDefaultHeaderHeight } from "@react-navigation/elements";
import { act, render, screen } from "@testing-library/react-native";
import type { ReactElement, ReactNode } from "react";
import { Platform, ScrollView, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { BrandClockProvider } from "../../brand";
import {
  contrastFailures,
  DEVICE,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
import {
  BUNDLED_THEME,
  mobileColorsFor,
  ThemeProvider,
  useTheme,
  variantFor,
} from "../../ui/theme";
import {
  agentFixture,
  capabilities,
  jobFixture,
  listResult,
  MAIN,
  outputPage,
} from "./__fixtures__/agents";
import { AgentsView } from "./AgentsSheet";
import { jobRows, type JobCancel } from "./jobs";
import { JobsList } from "./JobsSection";
import type { AgentScope } from "./model";
import {
  disposeStorages,
  liveWith,
  MACHINE,
  renderThreadStack,
  settle,
  startData,
  THREAD,
} from "./testing/real-data";

// The phone layout on iOS 26+: thread headers are transparent Liquid Glass
// (GLASS_HEADER), so the screen starts under the header and the status bar.
// Android (and iOS before 26) gets the opaque header.
jest.mock("../../ui/GlassCapsule", () => ({
  ...jest.requireActual<object>("../../ui/GlassCapsule"),
  LIQUID_GLASS:
    jest.requireActual<{ Platform: { OS: string } }>("react-native").Platform.OS === "ios",
}));

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);

// LegendList mounts rows only after native measurement; render every row.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: never, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn(), scrollToIndex: jest.fn() }));
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        testID?: string;
      };
      return (
        <View testID={p.testID}>
          {p.ListHeaderComponent}
          {p.data.map((entry, index) => (
            <View key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</View>
          ))}
        </View>
      );
    }),
  };
});

const NOW = 1_760_000_600_000;
/** Fixed time so elapsed clocks and saved dates render the same on every run. */
jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
afterAll(disposeStorages);

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <ScrollView style={{ backgroundColor: colors.screen, padding: 14 }}>{children}</ScrollView>
  );
}

const LIVE: AgentScope = {
  online: true,
  rootLive: true,
  archived: false,
  superseded: false,
  capabilities: capabilities(),
};
const started = NOW - 3 * 60_000;
const planner = agentFixture({
  id: "plan",
  agent: "planner",
  task: "Plan the migration",
  last_intent: "Reading the schema",
  created_at: started,
  duration_ms: 180_000,
  tool_count: 12,
});
const tester = agentFixture({
  id: "test",
  agent: "tester",
  parent_id: "plan",
  task: "Run the storage suite",
  current_tool: "bash",
  created_at: started + 30_000,
  duration_ms: 150_000,
  tool_count: 4,
});
const writer = agentFixture({
  id: "write",
  agent: "writer",
  task: "Write the release notes",
  state: "parked",
  status: "idle",
  live: false,
  duration_ms: 95_000,
  tool_count: 7,
});
const stopped = agentFixture({
  id: "stop",
  agent: "explorer",
  task: "Survey the old API",
  state: "terminated",
  status: "aborted",
  live: false,
  duration_ms: 40_000,
  tool_count: 3,
});
const advisor = agentFixture({
  id: "adv",
  agent: "advisor",
  kind: "advisor",
  task: "Review the plan",
  duration_ms: 20_000,
  tool_count: 1,
});
const all = [MAIN, planner, tester, writer, stopped, advisor];
const children = all.slice(1);
const noop = () => undefined;

const cancels = new Map<string, JobCancel>([
  ["j2", { phase: "confirming", label: "lint", sinceMs: NOW }],
  [
    "j3",
    {
      phase: "uncertain",
      label: "tests",
      message: "The connection dropped before the job was seen to stop.",
      seen: null,
    },
  ],
  ["j4", { phase: "cancelled", label: "bundle" }],
]);

const GALLERY: Record<string, ReactElement> = {
  Roster: (
    <AgentsView
      all={all}
      agents={children}
      scope={LIVE}
      savedMs={null}
      error={null}
      ledger={null}
      onOpen={noop}
    />
  ),
  RosterOffline: (
    <AgentsView
      all={all}
      agents={children}
      scope={{ ...LIVE, online: false }}
      savedMs={NOW - 2 * 60 * 60_000}
      error={null}
      ledger={null}
      onOpen={noop}
    />
  ),
  RosterEmpty: (
    <AgentsView
      all={[MAIN]}
      agents={[]}
      scope={LIVE}
      savedMs={null}
      error={null}
      ledger={null}
      onOpen={noop}
    />
  ),
  Jobs: (
    <JobsList
      rows={jobRows(
        [jobFixture("j1", "build"), jobFixture("j2", "lint"), jobFixture("j3", "tests")],
        cancels,
      )}
      live
      reason={null}
      onCancel={noop}
    />
  ),
  JobsOffline: (
    <JobsList
      rows={jobRows([], new Map([["j4", cancels.get("j4")!]]))}
      live={false}
      reason="The machine is offline."
      onCancel={noop}
    />
  ),
};

const APPEARANCES: Appearance[] = ["light", "dark"];
const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`Agents on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(GALLERY))("%s", async (name) => {
    await render(
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <BrandClockProvider reducedMotion>
            <Surface>{GALLERY[name]!}</Surface>
          </BrandClockProvider>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
    const tree = screen.toJSON();
    expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });

  it("ChildThread", async () => {
    const h = await startData();
    h.reads.set("agents.output", () => ({
      result: {
        command: "agents.output",
        result: outputPage("test", [
          ["user", "Run the storage suite", started + 30_000],
          ["assistant", "Running the suite now.", started + 31_000],
          ["toolCall", 'bash({"command":"bun test src/storage"})', started + 32_000, "call-1"],
        ]),
      },
    }));
    await renderThreadStack(
      h.data,
      { route: "ChildThread", params: { machine: MACHINE, thread: THREAD, child: "test" } },
      appearance,
    );
    await h.snapshot(liveWith({ controls: listResult([MAIN, planner, tester, writer]) }));
    await act(settle);
    const tree = screen.toJSON();
    expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
    await h.stop();
  });
});

type HostNode = { type: string; props: Record<string, unknown>; children: HostNode[] | null };

/** The first rendered host element of `type`, depth first. */
function findHost(node: unknown, type: string): HostNode | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findHost(child, type);
      if (found) return found;
    }
    return null;
  }
  const host = node as HostNode;
  return host.type === type ? host : findHost(host.children, type);
}

/** Phones by their status-bar area: a notch, the Dynamic Island, and a tall Android camera cutout. */
const PHONES = Platform.select({
  ios: [
    ["notch (iPhone 14)", 47],
    ["Dynamic Island (iPhone 15)", 59],
    ["Dynamic Island (iPhone 16 Pro)", 62],
  ],
  default: [
    ["status bar", 24],
    ["camera cutout (Pixel 6)", 37],
    ["tall cutout", 48],
  ],
}) as readonly (readonly [string, number])[];

describe(`Child thread layout on ${DEVICE.name}`, () => {
  it.each(PHONES)("keeps the lineage bar clear of the status bar with a %s", async (_name, top) => {
    const h = await startData();
    h.reads.set("agents.output", () => ({
      result: { command: "agents.output", result: outputPage("test", [["assistant", "Hi.", 1]]) },
    }));
    const metrics = { ...SAFE_AREA_METRICS, insets: { ...SAFE_AREA_METRICS.insets, top } };
    await renderThreadStack(
      h.data,
      { route: "ChildThread", params: { machine: MACHINE, thread: THREAD, child: "test" } },
      "dark",
      metrics,
    );
    await h.snapshot(liveWith({ controls: listResult([MAIN, planner, tester, writer]) }));
    const header = findHost(screen.toJSON(), "RNSScreenStackHeaderConfig");
    const offset = StyleSheet.flatten(screen.getByTestId("child.top").props.style).paddingTop;
    if (Platform.OS === "ios") {
      // Glass header over the content: the bar starts at the header's bottom
      // edge (the navigation bar under the status bar), never inside the
      // status bar.
      expect(header?.props.translucent).toBe(true);
      expect(offset).toBe(getDefaultHeaderHeight(metrics.frame, false, top));
      expect(offset).toBeGreaterThan(top + 30);
    } else {
      // Opaque header: the screen is laid out below the header and its status
      // bar inset, so the bar adds no offset of its own.
      expect(header?.props.translucent).toBe(false);
      expect(offset).toBe(0);
    }
    await h.stop();
  });
});
