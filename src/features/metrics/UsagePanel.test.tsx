import type { RequestView } from "@melonsmasher/noli-contracts";
import { act, render, screen } from "@testing-library/react-native";

import { ThemeProvider } from "../../ui/theme";
import { project } from "../inbox/__fixtures__/threads";
import { STRESS_ICONS } from "../inbox/stress/icons";
import { storedIconCache } from "../projects/__fixtures__/icon-cache";
import { ProjectIconCacheContext } from "../projects/ProjectIcon";
import { PERIODS, usageQuery } from "./periods";
import { emptyUsageState } from "./usage-page";
import { UsageBody, usageFilterOptions } from "./UsagePanel";
import { Breakdown } from "./UsageSections";
import { collapseProjectRows } from "./usage-projects";
import {
  HOUR,
  NOW,
  account,
  overview,
  row,
  totals,
  usd,
  window as quotaWindow,
} from "./__fixtures__/usage";

const SAVED = NOW - 2 * HOUR;

jest.mock("../../navigation/useRouteVisible", () => ({
  ...jest.requireActual<object>("../../navigation/useRouteVisible"),
  useRouteVisible: () => true,
}));

it("restores a grouped project's cached icon after checkout metadata arrives offline", async () => {
  const repository = {
    key: "example.com/team/noli",
    remote: "https://example.com/team/noli.git",
    host: "example.com",
    path: "team/noli",
  };
  const first = project("one", "noli", { repository });
  const second = project("two", "noli-worktree", { repository });
  const asset = STRESS_ICONS.p0!;
  const cache = storedIconCache([{ machineId: "mac", project: first, asset }]);
  const rows = [
    row(JSON.stringify(["srv-1", first.id]), "First checkout", 3),
    row(JSON.stringify(["srv-2", second.id]), "Second checkout", 7),
  ];
  const draw = (known: boolean) => (
    <ThemeProvider appearance="dark">
      <ProjectIconCacheContext value={cache}>
        <Breakdown
          mode="usage"
          dimension="project"
          onDimension={() => undefined}
          rows={collapseProjectRows(
            rows,
            known
              ? [
                  { machineId: "mac", serverId: "srv-1", machineLabel: "Mac", project: first },
                  { machineId: "pc", serverId: "srv-2", machineLabel: "PC", project: second },
                ]
              : [],
          )}
          loading={false}
          error={undefined}
        />
      </ProjectIconCacheContext>
    </ThemeProvider>
  );
  try {
    const view = await render(draw(false));
    expect(screen.getByText("First checkout")).toBeOnTheScreen();
    await view.rerender(draw(true));
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setImmediate(resolve);
      await promise;
    });
    expect(screen.getByLabelText(/^noli: .* tokens, 10 requests, 10 attempts$/)).toBeOnTheScreen();
    const image = screen.getByTestId("metrics.project.repository:example.com/team/noli.icon.image");
    expect(asset.variants.map((variant) => variant.data_url)).toContain(image.props.source.uri);
    expect(screen.queryByText("Second checkout")).toBeNull();
    await view.unmount();
  } finally {
    cache.dispose();
  }
});

it("keeps the ledger limit warning after project groups collapse", async () => {
  const draw = (rawRowCount: number) => (
    <ThemeProvider appearance="dark">
      <Breakdown
        mode="usage"
        dimension="project"
        onDimension={() => undefined}
        rows={[row("repository:example.com/team/noli", "noli", 10000)]}
        rawRowCount={rawRowCount}
        loading={false}
        error={undefined}
      />
    </ThemeProvider>
  );
  const view = await render(draw(10000));
  expect(screen.getByText(/Quieter groups may be missing/)).toBeOnTheScreen();
  await view.rerender(draw(9999));
  expect(screen.queryByText(/Quieter groups may be missing/)).toBeNull();
});

it("ages a saved page's quota cards against the current clock and marks them last known", async () => {
  // Saved while fresh: observed a minute before the save, resetting an hour after it.
  const saved = overview({
    quota: [
      account({ windows: [quotaWindow({ observed_ms: SAVED - 60_000, resets_ms: SAVED + HOUR })] }),
    ],
  });
  await render(
    <ThemeProvider appearance="dark">
      <UsageBody
        mode="usage"
        state={{
          ...emptyUsageState("k"),
          source: "snapshot",
          savedMs: SAVED,
          overview: saved,
          query: usageQuery(PERIODS[1]!, SAVED, null),
        }}
        recent={{ page: null, loading: false, error: "" }}
        recentOpen={false}
        onToggleRecent={() => undefined}
        period={PERIODS[1]!}
        focus={null}
        onFocus={() => undefined}
        focusConnected={false}
        reporter={null}
        offline
        dimension="model"
        onDimension={() => undefined}
        now={NOW}
        width={360}
      />
    </ThemeProvider>,
  );
  expect(screen.getByTestId("metrics.quota.lastKnown")).toHaveTextContent("Last known · 2 h ago");
  expect(screen.getByTestId("metrics.quota.freshness")).toHaveTextContent(
    "Stale observation · Reported 2h ago",
  );
  expect(screen.getByTestId("metrics.quota.reset")).toHaveTextContent("Reported reset time passed");
  expect(screen.getByTestId("metrics.quota.depletion")).toHaveTextContent(
    "Estimate unavailable · observation older than 15m",
  );
});

it("shows a partial cost without a + and says some costs aren't known yet", async () => {
  const partial = overview({
    totals: totals(40, { api_charges_usd: usd(1.25, "partial") }),
  });
  await render(
    <ThemeProvider appearance="dark">
      <UsageBody
        mode="costs"
        state={{
          ...emptyUsageState("k"),
          source: "live",
          overview: partial,
          query: usageQuery(PERIODS[1]!, NOW, null),
        }}
        recent={{ page: null, loading: false, error: "" }}
        recentOpen={false}
        onToggleRecent={() => undefined}
        period={PERIODS[1]!}
        focus={null}
        onFocus={() => undefined}
        focusConnected={false}
        reporter={null}
        offline={false}
        dimension="model"
        onDimension={() => undefined}
        now={NOW}
        width={360}
      />
    </ThemeProvider>,
  );
  const statement = screen.getByTestId("metrics.costs.statement");
  expect(statement).toHaveTextContent("$2.05");
  expect(statement.props.children).not.toMatch(/\+/);
  expect(statement).toHaveProp("accessibilityLabel", "$2.05. Some costs aren't known yet");
  expect(
    screen.getByTestId("metrics.costs.partial", { includeHiddenElements: true }),
  ).toHaveTextContent("Some costs aren't known yet");
  expect(screen.getByTestId("metrics.costs.api")).not.toHaveTextContent(/\+/);
});

describe("a partial amount says so wherever it is shown", () => {
  const NOTE = "Some costs aren't known yet";
  /** Studio's API charges leave some costs out; Laptop's are whole. */
  const studio = row("srv-1", "Studio", 30, { api_charges_usd: usd(1.25, "partial") });
  const laptop = row("srv-2", "Laptop", 10);
  const request: RequestView = {
    account_label: "Work",
    at_ms: NOW - HOUR,
    attempts: [],
    machine_label: "Studio",
    model_label: "Claude Opus 5.5",
    status_label: "Succeeded",
    thread_label: "Map the timeline",
    totals: totals(1, { api_charges_usd: usd(0.5, "partial") }),
  };

  async function drawCosts() {
    await render(
      <ThemeProvider appearance="dark">
        <UsageBody
          mode="costs"
          state={{
            ...emptyUsageState("k"),
            source: "live",
            overview: overview({ totals: totals(40, { api_charges_usd: usd(1.25, "partial") }) }),
            rows: [row("opus", "Claude Opus 5.5", 30, { api_charges_usd: usd(1.25, "partial") })],
            fleetRows: [studio, laptop],
            query: usageQuery(PERIODS[1]!, NOW, null),
          }}
          recent={{ page: { rows: [request] }, loading: false, error: "" }}
          recentOpen
          onToggleRecent={() => undefined}
          period={PERIODS[1]!}
          focus={null}
          onFocus={() => undefined}
          focusConnected={false}
          reporter={null}
          offline={false}
          dimension="model"
          onDimension={() => undefined}
          now={NOW}
          width={360}
        />
      </ThemeProvider>,
    );
  }

  it("names it on the fleet ribbon segment, and only on the partial one", async () => {
    await drawCosts();
    expect(screen.getByTestId("metrics.ribbon.api.srv-1").props.accessibilityLabel).toBe(
      `Studio: $1.25, 93% of api charges. ${NOTE}`,
    );
    expect(screen.getByTestId("metrics.ribbon.api.srv-2").props.accessibilityLabel).not.toMatch(
      NOTE,
    );
    expect(screen.getByTestId("metrics.ribbon.plan.srv-1").props.accessibilityLabel).not.toMatch(
      NOTE,
    );
  });

  it("names it on the machine filter's combined amount, in the header menu", async () => {
    await drawCosts();
    // The machines are in the header's filter menu now (T3 UsageRouteScreen), not chips.
    expect(screen.queryByTestId("metrics.machines.srv-1")).toBeNull();
    expect(
      usageFilterOptions([studio, laptop], "costs").map(({ label, subtitle }) => [label, subtitle]),
    ).toEqual([
      ["Studio", `$1.85. ${NOTE}`],
      ["Laptop", "$0.30"],
    ]);
  });

  it("names it on the breakdown row", async () => {
    await drawCosts();
    expect(
      screen.getByLabelText(
        `Claude Opus 5.5: $1.25 API charges, $0.60 plan usage at API prices. ${NOTE}`,
      ),
    ).toBeOnTheScreen();
  });

  it("says it on a recent charge, in its visible line", async () => {
    await drawCosts();
    expect(screen.getByText(`$0.50 API charges · $0.02 at API prices · ${NOTE}`)).toBeOnTheScreen();
  });

  it("names it on the API charges figure, not the whole plan figure", async () => {
    await drawCosts();
    expect(screen.getByLabelText(`API charges: $1.25. ${NOTE}`)).toBeOnTheScreen();
    expect(screen.getByLabelText("Plan usage at API prices: $0.80")).toBeOnTheScreen();
  });
});
