import type { ModelComparison, ServerInfo } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { ScrollView } from "react-native";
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
import { machineHealth } from "./health";
import { MachineHealth } from "./MachineHealth";
import { ComparisonBody } from "./ModelComparison";
import { QuotaCards } from "./QuotaCards";
import { PERIODS, usageQuery } from "./periods";
import { SessionStatistics } from "./SessionSheet";
import { emptyUsageState, type UsagePageState } from "./usage-page";
import { UsageBody, type UsageBodyProps } from "./UsagePanel";
import {
  CLAUDE_QUOTA_CASES,
  DAY,
  HOUR,
  NO_SAVINGS,
  NOW,
  account,
  overview,
  point,
  row,
  tok,
  totals,
  usd,
  window as quotaWindow,
} from "./__fixtures__/usage";

/** Fixed time so ages and resets render the same on every run. */
jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <ScrollView style={{ backgroundColor: colors.screen, padding: 14 }}>{children}</ScrollView>
  );
}

const week = PERIODS[1]!;
/** Daily buckets start at UTC midnight, as the ledger answers them. */
const TODAY = Math.floor(NOW / DAY) * DAY;
const query = usageQuery(week, NOW, null);

const live: UsagePageState = {
  ...emptyUsageState("usage:week:fleet:model"),
  source: "live",
  query,
  overview: overview({
    quota: [
      account({
        windows: [
          quotaWindow({ depletion_ms: NOW + HOUR }),
          quotaWindow({ label: "Weekly", used_percent: 91, observed_ms: NOW - 2 * HOUR }),
        ],
      }),
      account({
        account_label: "work@example.com",
        windows: [quotaWindow({ used_percent: null })],
      }),
    ],
    plan_savings: {
      ...NO_SAVINGS,
      accounts: 1,
      api_equivalent_usd: usd(0.8),
      missing_price_accounts: ["Claude Max (sam@example.com)"],
    },
    freshness: [
      {
        machine_label: "Laptop",
        online: false,
        status_label: "Asleep",
        last_event_ms: NOW - 3 * HOUR,
      },
    ],
  }),
  series: [
    point(TODAY - 5 * DAY, 4),
    point(TODAY - 4 * DAY, 9, {
      api_charges_usd: usd(0.09, "estimated"),
      output: tok(4500, "estimated"),
    }),
    point(TODAY - 3 * DAY, 2, {
      input: tok(null, "unknown", "unknown"),
      output: tok(null, "unknown", "unknown"),
      cache_read: tok(null, "unknown", "unknown"),
      cache_write: tok(null, "unknown", "unknown"),
      api_charges_usd: usd(null, "unknown", "unknown"),
    }),
    point(TODAY - DAY, 6),
  ],
  rows: [
    row("opus", "Claude Opus 5.5", 30),
    row("sonnet", "Claude Sonnet 5", 10, { api_charges_usd: usd(0, "reported", "partial") }),
  ],
  fleetRows: [row("srv-1", "Studio", 30), row("srv-2", "Laptop", 10)],
};

const base: Omit<UsageBodyProps, "mode" | "state"> = {
  recent: { page: null, loading: false, error: "" },
  recentOpen: false,
  onToggleRecent: () => undefined,
  period: week,
  focus: null,
  onFocus: () => undefined,
  focusConnected: false,
  reporter: "Studio",
  offline: false,
  dimension: "model",
  onDimension: () => undefined,
  now: NOW,
  width: DEVICE.width - 28,
};

const comparison = {
  context_reserve_tokens: 0,
  data: { stale: false },
  enabled: true,
  exclusions: [{ model: "local/llama", reason: "No benchmark record" }],
  frontier: { kind: "pareto" },
  judge_inherits_main: false,
  judge_model: "anthropic/claude-sonnet-5",
  pairs: [
    {
      model: "anthropic/claude-opus-5-5",
      name: "Claude Opus 5.5",
      effort: "high",
      cost_per_task_micros: 420_000,
      intelligence_milli: 71_000,
      frontier: true,
      estimated: false,
      judge_candidate: true,
      record_id: "r1",
    },
    {
      model: "anthropic/claude-sonnet-5",
      name: "Claude Sonnet 5",
      effort: "medium",
      cost_per_task_micros: 90_000,
      intelligence_milli: 63_000,
      frontier: true,
      estimated: false,
      judge_candidate: true,
      record_id: "r2",
    },
    {
      model: "openai/gpt-6",
      name: "GPT-6",
      effort: "low",
      cost_per_task_micros: 150_000,
      intelligence_milli: 58_000,
      frontier: false,
      estimated: true,
      judge_candidate: false,
      record_id: "r3",
    },
  ],
  policy_revision: 3,
  task_context_note: "",
} as unknown as ModelComparison;

const info = {
  agent_protocol_version: 1,
  agents: [{ id: "omp", name: "OMP", state: "available", detail: "", version: "18.8.6" }],
  arch: "aarch64",
  checked_ms: NOW - 5 * 60_000,
  context_reference_api: 1,
  database: { head: 1234, schema_version: 1 },
  forges: [],
  home: "/Users/sam",
  hostname: "studio",
  model_catalogs: { default: { models: [], refreshing: false, roles: [], fetched_ms: NOW - HOUR } },
  omp_setup: {
    update: { can_update: false, checking: false, updating: false, current_version: "18.8.6" },
  },
  os: "macos",
  server_id: "srv-1",
  server_version: "0.1.0",
  started_ms: NOW - 2 * HOUR,
  ui_api_version: 1,
  wire_version: 1,
} as ServerInfo;

const liveSession = {
  capabilities: [],
  process: "live",
  queue: { follow_up: [], steering: [] },
  running_tools: [],
  statuses: [
    { key: "noli.cost-total", text: "4.5" },
    { key: "noli.cost-task-results", text: "1" },
    { key: "noli.cost-subagents", text: "1" },
    { key: "noli.cost-advisors", text: "0" },
    { key: "noli.cost-subscription", text: "true" },
    { key: "noli.context-limit", text: "160000" },
    { key: "noli.throughput", text: "42.5" },
  ],
  subagents: [],
  widgets: [],
  session: {
    activity: "idle",
    context: { tokens: 150_000, window: 200_000, percent: 75 },
    model: { id: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
    thinking: "high",
  },
} as never;

const GALLERY: Record<string, ReactNode> = {
  ...Object.fromEntries(
    Object.entries(CLAUDE_QUOTA_CASES).map(([name, accounts]) => [
      `Claude${name}`,
      <QuotaCards key={name} accounts={accounts} kind="limits" now={NOW} />,
    ]),
  ),
  ClaudeAccountStatusLimited: (
    <QuotaCards
      accounts={[account({ account_id: "limited", windows: [] })]}
      accountStates={[
        {
          id: "limited",
          provider: "anthropic",
          kind: "subscription",
          label: "sam@example.com",
          status: { status: "limit_reached", resets_ms: NOW + HOUR },
        },
      ]}
      kind="limits"
      now={NOW}
    />
  ),
  UsageFleet: <UsageBody {...base} mode="usage" state={live} />,
  CostsMissingPrice: <UsageBody {...base} mode="costs" state={live} />,
  UsagePickedOfflineMachine: (
    <UsageBody
      {...base}
      mode="usage"
      state={live}
      focus={{ key: "srv-2", label: "Laptop" }}
      focusConnected={false}
    />
  ),
  UsageLastKnown: (
    <UsageBody
      {...base}
      mode="usage"
      offline
      state={{ ...live, source: "snapshot", savedMs: NOW - 2 * HOUR, fleetRows: [] }}
    />
  ),
  UsageOfflineNothingSaved: (
    <UsageBody {...base} mode="usage" offline state={emptyUsageState("k")} />
  ),
  UsageUnavailable: (
    <UsageBody {...base} mode="usage" state={{ ...emptyUsageState("k"), unavailable: true }} />
  ),
  UsageNoConsumption: (
    <UsageBody
      {...base}
      mode="usage"
      state={{ ...live, overview: overview({ totals: totals(0), quota: [] }), fleetRows: [] }}
    />
  ),
  UsagePartFailed: (
    <UsageBody
      {...base}
      mode="usage"
      state={{ ...live, series: [], failed: { series: "Series failed" } }}
    />
  ),
  ModelComparison: (
    <ComparisonBody
      view={{
        comparison,
        answeredMachine: "m1",
        loading: false,
        unavailable: false,
        error: "",
        selectedKey: null,
        hoverKey: null,
      }}
      target={{ machineId: "m1", connected: true }}
      machineLabel="Studio"
      width={DEVICE.width - 28}
      onRefresh={() => undefined}
      onSelect={() => undefined}
    />
  ),
  ModelComparisonOffline: (
    <ComparisonBody
      view={{
        comparison,
        answeredMachine: "m1",
        loading: false,
        unavailable: false,
        error: "",
        selectedKey: null,
        hoverKey: null,
      }}
      target={{ machineId: "m1", connected: false }}
      machineLabel="Studio"
      width={DEVICE.width - 28}
      onRefresh={() => undefined}
      onSelect={() => undefined}
    />
  ),
  MachineHealth: (
    <MachineHealth
      sections={machineHealth({
        info,
        connection: {
          state: "connected",
          method: "paired_key",
          serverId: "srv-1",
          sessionId: "session-1",
          features: [],
        },
        source: "live",
        savedMs: null,
        now: NOW,
      })}
    />
  ),
  MachineHealthOffline: (
    <MachineHealth
      sections={machineHealth({
        info,
        connection: { state: "offline" },
        source: "cache",
        savedMs: NOW - 10 * 60_000,
        now: NOW,
      })}
    />
  ),
  SessionStatistics: (
    <SessionStatistics
      live={liveSession}
      child={null}
      childSelected={false}
      ledger={null}
      availability="current"
    />
  ),
  SessionStatisticsChildUnavailable: (
    <SessionStatistics
      live={liveSession}
      child={null}
      childSelected
      ledger={totals(3)}
      availability="current"
    />
  ),
  SessionStatisticsLoading: (
    <SessionStatistics
      live={null}
      child={null}
      childSelected={false}
      ledger={null}
      availability="loading"
    />
  ),
  SessionStatisticsLastKnown: (
    <SessionStatistics
      live={liveSession}
      child={null}
      childSelected={false}
      ledger={null}
      availability="stale"
      staleSinceMs={NOW - 3 * 60_000}
      now={NOW}
    />
  ),
  SessionStatisticsOffline: (
    <SessionStatistics
      live={null}
      child={null}
      childSelected={false}
      ledger={null}
      availability="offline"
    />
  ),
};

const APPEARANCES: Appearance[] = ["light", "dark"];

const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`Metrics on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(GALLERY))("%s", async (name) => {
    await render(
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        <ThemeProvider appearance={appearance}>
          <BrandClockProvider reducedMotion>
            <Surface>{GALLERY[name]}</Surface>
          </BrandClockProvider>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
    const tree = screen.toJSON();
    expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });
});
