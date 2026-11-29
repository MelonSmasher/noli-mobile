import type { AccountView, Project, UsageProject } from "@melonsmasher/noli-contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { AppDataContext, type AppData } from "../../data";
import { settle } from "../../storage/testing/harness";
import { project } from "../inbox/__fixtures__/threads";
import { STRESS_ICONS } from "../inbox/stress/icons";
import { ThemeProvider } from "../../ui/theme";
import { MetricsScreen } from "./MetricsScreen";
import { openGateway, sendGateway, start, tests } from "./__fixtures__/data-harness";
import { overview, row, totals } from "./__fixtures__/usage";

afterAll(() => {
  for (const test of tests) test.dispose();
});

let mockVisible = true;
jest.mock("../../navigation/useRouteVisible", () => ({
  ...jest.requireActual<object>("../../navigation/useRouteVisible"),
  useRouteVisible: () => mockVisible,
}));
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({
    navigate: jest.fn(),
    goBack: jest.fn(),
    setOptions: jest.fn(),
    getState: () => ({ index: 1 }),
  }),
}));

function ui(data: AppData) {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="dark">
        <AppDataContext.Provider value={data}>
          <MetricsScreen />
        </AppDataContext.Provider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

beforeEach(() => {
  mockVisible = true;
});

it("reads usage from the connected machine and shows it", async () => {
  const { data } = await start();
  await render(ui(data));
  await act(settle);
  expect(screen.getByTestId("metrics.usage.statement")).toHaveTextContent("144k tokens");
  expect(screen.getAllByTestId("metrics.quota.window")).toHaveLength(1);
  await act(() => data.stop());
});

it("resolves historical projects and icons without pairing their origins", async () => {
  const asset = STRESS_ICONS.p0!;
  const projects: UsageProject[] = [
    {
      key: JSON.stringify(["build-host", "noli"]),
      name: "noli",
      repository_key: "example.com/team/noli",
      icon: { source_hash: asset.source_hash, data_url: asset.data_url },
    },
    {
      key: JSON.stringify(["workspace", "noli"]),
      name: "noli",
      repository_key: "example.com/team/noli",
      icon: null,
    },
    {
      key: JSON.stringify(["workspace", "panoptes"]),
      name: "panoptes",
      repository_key: "example.com/team/panoptes",
      icon: null,
    },
  ];
  const projectRows = projects.map((project, index) =>
    row(project.key, `Project · remote ${index}`, [3, 7, 12][index]!),
  );
  const { data } = await start((request) => {
    if (request.op === "usage.projects") return projects;
    if (request.op === "usage.overview") return overview({ totals: totals(22) });
    if (request.op === "usage.series") return [];
    if (request.op === "usage.breakdown") return request.by === "project" ? projectRows : [];
    throw new Error(`unexpected ${request.op}`);
  });
  await render(ui(data));
  await act(settle);
  const breakdown = within(screen.getByTestId("metrics.usage.breakdown"));
  expect(breakdown.getByLabelText(/^noli: .* tokens, 10 requests, 10 attempts$/)).toBeOnTheScreen();
  expect(
    breakdown.getByLabelText(/^panoptes: .* tokens, 12 requests, 12 attempts$/),
  ).toBeOnTheScreen();
  expect(breakdown.queryByText(/Project · remote/)).toBeNull();
  expect(
    breakdown.getByTestId("metrics.project.repository:example.com/team/noli.icon.image").props
      .source.uri,
  ).toBe(asset.data_url);
  await act(() => data.stop());
});

it.each(["usage", "costs"] as const)(
  "regroups %s as project identities arrive without refetching usage",
  async (mode) => {
    const projectRows = [
      row(JSON.stringify(["srv-1", "one"]), "First checkout", 3),
      row(JSON.stringify(["srv-1", "two"]), "Second checkout", 4),
    ];
    const { data, double, gatewayCalls } = await start((request) => {
      if (request.op === "usage.overview") return overview({ totals: totals(7) });
      if (request.op === "usage.series") return [];
      if (request.op === "usage.projects") return [];
      if (request.op === "usage.breakdown") {
        if (request.by === "project") return projectRows;
        if (request.by === "provider") return [row("anthropic", "anthropic", 7)];
        return [row(request.by === "machine" ? "srv-1" : "opus", "Model or machine", 7)];
      }
      throw new Error(`unexpected ${request.op}`);
    });
    await render(ui(data));
    await act(settle);
    if (mode === "costs") {
      await fireEvent.press(screen.getByTestId("metrics.tabs.costs"));
      await act(settle);
    }
    const calls = gatewayCalls.length;
    const breakdown = () => within(screen.getByTestId(`metrics.${mode}.breakdown`));
    expect(breakdown().getByText("First checkout")).toBeOnTheScreen();
    expect(breakdown().getByText("Second checkout")).toBeOnTheScreen();

    const repository: NonNullable<Project["repository"]> = {
      host: "github.com",
      path: "team/noli",
      key: "github.com/team/noli",
      remote: "git@github.com:team/noli.git",
    };
    await act(async () => {
      double.send(
        double.latest("shell"),
        "shell",
        [
          {
            type: "snapshot",
            reason: "initial",
            position: 1,
            projects: [
              project("one", "noli", { repository }),
              project("two", "noli-worktree", { repository }),
            ],
            threads: [],
          },
        ],
        1,
      );
      await settle();
    });
    expect(breakdown().queryByText("First checkout")).toBeNull();
    expect(breakdown().queryByText("Second checkout")).toBeNull();
    expect(
      breakdown().getByLabelText(
        mode === "usage"
          ? /^noli: .* tokens, 7 requests, 7 attempts$/
          : "noli: $0.07 API charges, $0.14 plan usage at API prices",
      ),
    ).toBeOnTheScreen();
    expect(gatewayCalls).toHaveLength(calls);

    await fireEvent.press(screen.getByTestId("metrics.dimension.model"));
    await act(settle);
    expect(breakdown().getByText("Model or machine")).toBeOnTheScreen();
    expect(breakdown().queryByText("noli")).toBeNull();

    await fireEvent.press(screen.getByTestId("metrics.dimension.provider"));
    await act(settle);
    expect(
      breakdown().getByLabelText(
        mode === "usage"
          ? /^Anthropic: .* tokens, 7 requests, 7 attempts$/
          : "Anthropic: $0.07 API charges, $0.14 plan usage at API prices",
      ),
    ).toBeOnTheScreen();
    expect(breakdown().queryByText("Model or machine")).toBeNull();
    await act(() => data.stop());
  },
);

it("identifies same-email machine-local accounts across the fleet as metadata arrives", async () => {
  const { data, double, gatewayCalls } = await start((request) => {
    if (request.op === "usage.overview") return overview({ totals: totals(7) });
    if (request.op === "usage.series") return [];
    if (request.op === "usage.breakdown")
      return request.by === "account"
        ? [row("claude", "sam@example.com", 3), row("codex", "sam@example.com", 4)]
        : [row("srv-1", "Studio", 7)];
    throw new Error(`unexpected ${request.op}`);
  });
  await act(async () => {
    double.setOther({
      state: "connected",
      server: { server_id: "srv-2" },
      session: { method: "paired_key", session_id: "session-2" },
      features: [],
    });
    await settle();
  });
  await render(ui(data));
  await act(settle);
  await fireEvent.press(screen.getByTestId("metrics.dimension.account"));
  await act(settle);
  const rows = within(screen.getByTestId("metrics.usage.breakdown"));
  expect(rows.getAllByText("Provider unavailable")).toHaveLength(2);
  const calls = gatewayCalls.length;
  const account = (
    id: string,
    provider: AccountView["provider"],
    provider_label: string,
  ): AccountView => ({
    id,
    provider,
    provider_label,
    label: "sam@example.com",
    kind: "subscription",
    enabled: true,
    models: 1,
    order: 0,
    quota: [],
    status: { status: "ready" },
    synced: { kind: "this_machine_only" },
    weight: 1,
  });
  await act(async () => {
    const studio = data.gateway("mac")!.state;
    const desk = data.gateway("pc")!.state;
    studio.set({ ...studio.get(), accounts: [account("claude", "anthropic", "Anthropic")] });
    desk.set({ ...desk.get(), accounts: [account("codex", "open_ai", "OpenAI")] });
    await settle();
  });
  expect(
    rows.getByLabelText(/^sam@example\.com, Anthropic: .* tokens, 3 requests, 3 attempts$/),
  ).toBeOnTheScreen();
  expect(
    rows.getByLabelText(/^sam@example\.com, OpenAI: .* tokens, 4 requests, 4 attempts$/),
  ).toBeOnTheScreen();
  expect(rows.queryByText("Provider unavailable")).toBeNull();
  expect(gatewayCalls).toHaveLength(calls);
  await act(() => data.stop());
});

it("opens the Gateway stream only while Metrics is visible and foregrounded", async () => {
  const { data, double, setForeground } = await start();
  const view = await render(ui(data));
  await act(settle);
  expect(openGateway(double)).toHaveLength(1);

  // Covered by another route: released.
  mockVisible = false;
  await view.rerender(ui(data));
  await act(settle);
  expect(openGateway(double)).toEqual([]);

  mockVisible = true;
  await view.rerender(ui(data));
  await act(settle);
  expect(openGateway(double)).toHaveLength(1);

  // Background closes it; foreground resumes it.
  await act(async () => {
    setForeground(false);
    await settle();
  });
  expect(openGateway(double)).toEqual([]);
  await act(async () => {
    setForeground(true);
    await settle();
  });
  expect(openGateway(double)).toHaveLength(1);

  await view.unmount();
  await act(settle);
  expect(openGateway(double)).toEqual([]);
  await act(() => data.stop());
});

it("switches to Costs and Health without sending any Admin command", async () => {
  const { data, gatewayCalls } = await start();
  await render(ui(data));
  await act(settle);
  await fireEvent.press(screen.getByTestId("metrics.tabs.costs"));
  await act(settle);
  expect(screen.getByTestId("metrics.costs.statement")).toHaveTextContent("$1.20");
  await fireEvent.press(screen.getByTestId("metrics.tabs.health"));
  await act(settle);
  expect(screen.getByText("Connected · paired_key")).toBeTruthy();
  const reads = new Set(gatewayCalls.map((request) => request.op));
  expect([...reads].every((op) => op.startsWith("usage."))).toBe(true);
  await act(() => data.stop());
});

it("refreshes the shown page quietly on live usage, at most every 10 s", async () => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  try {
    const { data, double, gatewayCalls } = await start();
    await render(ui(data));
    await act(settle);
    const overviews = () =>
      gatewayCalls.filter((request) => request.op === "usage.overview").length;
    expect(overviews()).toBe(1);
    const [streamId] = openGateway(double);
    const live = (updated_ms: number) =>
      act(async () => {
        sendGateway(double, streamId!, {
          kind: "live",
          value: { updated_ms, threads: [{ thread_id: "t1", totals: totals(updated_ms) }] },
        });
        await settle();
      });
    // The stream's first value arrives with the first load: no extra read.
    await live(1);
    await live(2);
    await live(3);
    expect(overviews()).toBe(1);
    await act(async () => {
      jest.advanceTimersByTime(10_000);
      await settle();
    });
    expect(overviews()).toBe(2);
    expect(screen.getByTestId("metrics.usage.statement")).toHaveTextContent("144k tokens");
    await act(() => data.stop());
  } finally {
    jest.useRealTimers();
  }
});
