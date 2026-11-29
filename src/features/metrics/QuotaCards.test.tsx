import type { AccountQuotaView, AccountView, RateLimitView } from "@melonsmasher/noli-contracts";
import { render, screen, within } from "@testing-library/react-native";

import { ThemeProvider } from "../../ui/theme";
import { QuotaCards, type QuotaCardsProps } from "./QuotaCards";
import { CLAUDE_QUOTA_CASES, HOUR, NOW, account, rateLimit, window } from "./__fixtures__/usage";

const draw = (
  accounts: readonly AccountQuotaView[],
  accountStates?: QuotaCardsProps["accountStates"],
) => (
  <ThemeProvider appearance="dark">
    <QuotaCards accounts={accounts} accountStates={accountStates} kind="limits" now={NOW} />
  </ThemeProvider>
);

const WINDOW_CASES: [string, string[]][] = [
  ["VerifiedUltra", ["Weekly"]],
  ["UnverifiedUltra", ["5-hour", "Weekly"]],
  ["Max", ["5-hour", "Weekly"]],
  ["IdleFiveHour", ["5-hour", "Weekly"]],
  ["TeamMax", ["5-hour", "Weekly"]],
  ["TeamUltra", ["Weekly"]],
  ["NewerViewDropsFiveHour", ["Weekly"]],
  ["EqualNewestDropsFiveHour", ["Weekly"]],
  ["FiveHourReturns", ["5-hour", "Weekly"]],
  ["RenamedPlan", ["Weekly"]],
  ["UsageOnlyWindows", ["Weekly"]],
];

it.each(WINDOW_CASES)(
  "%s renders exactly the authoritative header windows",
  async (name, labels) => {
    await render(draw(CLAUDE_QUOTA_CASES[name]!));
    expect(screen.getAllByTestId("metrics.limits.account")).toHaveLength(1);
    const windows = screen.getAllByTestId("metrics.quota.window");
    expect(windows).toHaveLength(labels.length);
    labels.forEach((label, index) =>
      expect(within(windows[index]!).getByText(label)).toBeOnTheScreen(),
    );
    for (const excluded of [
      "5-hour",
      "Weekly · Overage included",
      "session",
      "weekly_all",
      "Weekly · Opus",
    ]) {
      if (!labels.includes(excluded)) expect(screen.queryByText(excluded)).toBeNull();
    }
  },
);

it("keeps an idle zero-percent 5-hour limit whose reset was not reported", async () => {
  await render(draw(CLAUDE_QUOTA_CASES.IdleFiveHour!));
  const idle = within(screen.getAllByTestId("metrics.quota.window")[0]!);
  expect(idle.getByText("0% used")).toBeOnTheScreen();
  expect(idle.getByText("Reset not reported")).toBeOnTheScreen();
});

it("renders every consumer tier including raw max and ultra without mutating reports", async () => {
  const reports = CLAUDE_QUOTA_CASES.ConsumerNames!;
  const rawPlans = reports.map((report) => report.plan);
  await render(draw(reports));
  expect(screen.getByText("Free")).toBeOnTheScreen();
  expect(screen.getByText("Pro")).toBeOnTheScreen();
  expect(screen.getAllByText("Max")).toHaveLength(2);
  expect(screen.getAllByText("Ultra")).toHaveLength(2);
  expect(reports.map((report) => report.plan)).toEqual(rawPlans);
});

it.each([
  ["TeamMax", "Team · Max usage tier"],
  ["TeamUltra", "Team · Ultra usage tier"],
])("%s identifies the organizational usage tier", async (name, label) => {
  await render(draw(CLAUDE_QUOTA_CASES[name]!));
  expect(screen.getByText(label)).toBeOnTheScreen();
  expect(screen.queryByText(/5x usage tier|20x usage tier/)).toBeNull();
});

it("renders current unified status, binding window, extra usage and every reported detail", async () => {
  await render(draw(CLAUDE_QUOTA_CASES.UnifiedCurrent!));
  for (const text of [
    "Approaching limit",
    "Binding limit · Weekly",
    "Extra usage · Limit reached (spend limit reached)",
    "Weekly warning threshold passed at 80%",
    "Extra usage this month · 24%",
    "Extra usage this channel · 12%",
    "5-hour grace · 0%",
    "Weekly grace · 2.5%",
    "Fallback model available",
    "Upgrade · usage tier",
  ])
    expect(screen.getByText(text)).toBeOnTheScreen();
  expect(screen.getByTestId("metrics.rateLimit.reset")).toHaveTextContent(/^Limit reset · /);
  expect(screen.getByText(/^Extra usage reset · /)).toBeOnTheScreen();
  expect(screen.getByTestId("metrics.rateLimit.freshness")).toHaveTextContent(
    "Reported by response headers 1m ago",
  );
  expect(screen.queryByText("Provider quota not reported.")).toBeNull();
  expect(screen.queryAllByTestId("metrics.quota.window")).toEqual([]);
});

it.each<[string, Partial<RateLimitView>, string]>([
  ["old", { observed_ms: NOW - HOUR }, "Stale observation · "],
  ["explicitly stale", { stale: true }, "Stale observation · "],
  ["future clock", { observed_ms: NOW + 60_001 }, "Observation clock mismatch · "],
  ["reset elapsed", { resets_ms: NOW }, "Awaiting update after reset · "],
])(
  "marks %s status last-reported and suppresses current-only details",
  async (_name, change, prefix) => {
    const current = CLAUDE_QUOTA_CASES.UnifiedCurrent![0]!;
    await render(draw([{ ...current, rate_limit: { ...current.rate_limit!, ...change } }]));
    expect(screen.getByText("Last reported · Approaching limit")).toBeOnTheScreen();
    expect(
      screen.getByText("Last reported · Extra usage · Limit reached (spend limit reached)"),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("metrics.rateLimit.freshness")).toHaveTextContent(
      new RegExp(`^${prefix}Reported by response headers `),
    );
    expect(screen.queryByTestId("metrics.rateLimit.reset")).toBeNull();
    expect(screen.queryByText(/^Extra usage reset · /)).toBeNull();
    expect(
      screen.queryByText(/warning threshold passed|grace ·|Fallback model available/),
    ).toBeNull();
  },
);

it("replaces a cached quota card wholesale when a fresh Weekly-only reading arrives", async () => {
  const old = account({
    windows: [window(), window({ label: "Weekly" })],
    rate_limit: rateLimit({ status: "rejected" }),
  });
  const view = await render(draw([old]));
  expect(screen.getByText("5-hour")).toBeOnTheScreen();
  expect(
    screen.getByText("Use Check now in Noli on a computer to recheck early."),
  ).toBeOnTheScreen();
  await view.rerender(draw(CLAUDE_QUOTA_CASES.VerifiedUltra!));
  expect(screen.queryByText("5-hour")).toBeNull();
  expect(screen.queryByTestId("metrics.rateLimit")).toBeNull();
  expect(screen.queryByTestId("metrics.quota.limited")).toBeNull();
  expect(screen.getByText("Weekly")).toBeOnTheScreen();
});

it("shows a non-actionable usage-limited hint and the reported reset", async () => {
  await render(draw(CLAUDE_QUOTA_CASES.UsageLimited!));
  expect(screen.getByTestId("metrics.quota.limited")).toHaveTextContent(/Limit reached · Resets/);
  expect(
    screen.getByText("Use Check now in Noli on a computer to recheck early."),
  ).toBeOnTheScreen();
  expect(screen.queryAllByRole("button")).toEqual([]);
});

it("keeps a rejected report with no reset limited even after it ages", async () => {
  await render(
    draw([
      account({
        rate_limit: rateLimit({ status: "rejected", observed_ms: NOW - HOUR, resets_ms: null }),
      }),
    ]),
  );
  expect(screen.getByText("Last reported · Limit reached")).toBeOnTheScreen();
  expect(
    within(screen.getByTestId("metrics.quota.limited")).getByText(
      "Use Check now in Noli on a computer to recheck early.",
    ),
  ).toBeOnTheScreen();
});

it("clears the usage-limited hint after a reported reset unless account status still blocks usage", async () => {
  const report = account({
    account_id: "shared",
    rate_limit: rateLimit({ status: "rejected", resets_ms: NOW }),
  });
  const view = await render(draw([report]));
  expect(screen.queryByTestId("metrics.quota.limited")).toBeNull();
  const status: Pick<AccountView, "id" | "provider" | "kind" | "label" | "status"> = {
    id: "shared",
    provider: "anthropic",
    kind: "subscription",
    label: "Renamed account",
    status: { status: "limit_reached", resets_ms: NOW + HOUR },
  };
  await view.rerender(draw([report], [status]));
  expect(screen.getByTestId("metrics.quota.limited")).toHaveTextContent(/Limit reached · Resets/);
  await view.rerender(draw([report], [{ ...status, id: "other-account" }]));
  expect(screen.queryByTestId("metrics.quota.limited")).toBeNull();
});

it("uses legacy account status only when the same-provider identity is unambiguous", async () => {
  const status = {
    id: "one",
    provider: "anthropic",
    kind: "subscription",
    label: "sam@example.com",
    status: { status: "limit_reached", resets_ms: null },
  } satisfies NonNullable<QuotaCardsProps["accountStates"]>[number];
  const view = await render(draw(CLAUDE_QUOTA_CASES.VerifiedUltra!, [status]));
  expect(screen.getByTestId("metrics.quota.limited")).toBeOnTheScreen();
  await view.rerender(draw(CLAUDE_QUOTA_CASES.VerifiedUltra!, [status, { ...status, id: "two" }]));
  expect(screen.queryByTestId("metrics.quota.limited")).toBeNull();
});

it("shows desktop's empty state without placeholder windows", async () => {
  await render(draw(CLAUDE_QUOTA_CASES.Empty!));
  expect(screen.getByText("Provider quota not reported.")).toBeOnTheScreen();
  expect(screen.queryAllByTestId("metrics.quota.window")).toEqual([]);
  expect(screen.queryByTestId("metrics.rateLimit")).toBeNull();
});

it("does not filter API-key or other-provider windows as Claude subscriptions", async () => {
  await render(
    draw([
      account({ kind: "api_key", windows: [window({ label: "session" })] }),
      account({
        provider: "open_ai",
        provider_label: "OpenAI",
        windows: [window({ label: "Weekly · model" })],
      }),
    ]),
  );
  expect(screen.getByText("session")).toBeOnTheScreen();
  expect(screen.getByText("Weekly · model")).toBeOnTheScreen();
});
