import type {
  AccountQuotaView,
  Money,
  PlanSavings,
  QuotaWindowView,
  RateLimitView,
  Tok,
  UsageOverview,
  UsagePoint,
  UsageRow,
  UsageTotals,
} from "@melonsmasher/noli-contracts";

/** Test fixtures only; production screens read real Gateway answers. */
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** 2026-10-18T12:00:00Z */
export const NOW = Date.UTC(2026, 9, 18, 12);

export const tok = (
  value: number | null,
  quality: Tok["quality"] = "reported",
  completeness: Tok["completeness"] = "complete",
): Tok => ({
  value,
  quality,
  completeness,
});

export const usd = (
  value: number | null,
  quality: Money["quality"] = "reported",
  completeness: Money["completeness"] = "complete",
): Money => ({
  usd: value,
  quality,
  completeness,
});

export function totals(requests: number, overrides: Partial<UsageTotals> = {}): UsageTotals {
  return {
    requests,
    attempts: requests,
    failures: 0,
    input: tok(requests * 1000),
    output: tok(requests * 500),
    cache_read: tok(requests * 2000),
    cache_write: tok(requests * 100),
    reasoning: tok(requests * 50),
    api_charges_usd: usd(requests / 100),
    subscription_value_usd: usd(requests / 50),
    ttft_p50_ms: 640,
    latency_p50_ms: 2400,
    interval: { resolution: "hour", start_ms: NOW - 7 * DAY, end_ms: NOW },
    ...overrides,
  };
}

export const NO_SAVINGS: PlanSavings = {
  accounts: 0,
  api_equivalent_usd: usd(0),
  configured_plan_cost_usd: null,
  value_ratio: null,
  missing_price_accounts: [],
  uses_fleet_prices: true,
  account_selection_complete: true,
};

export function window(overrides: Partial<QuotaWindowView> = {}): QuotaWindowView {
  return {
    label: "5-hour",
    used_percent: 40,
    resets_ms: NOW + 2 * HOUR,
    observed_ms: NOW - 60_000,
    stale: false,
    burn_rate_percent_per_hour: 10,
    depletion_ms: null,
    ...overrides,
  };
}

export function account(overrides: Partial<AccountQuotaView> = {}): AccountQuotaView {
  return {
    account_label: "sam@example.com",
    provider: "anthropic",
    provider_label: "Anthropic",
    kind: "subscription",
    plan: "default_claude_max_20x",
    windows: [window()],
    ...overrides,
  };
}

export function rateLimit(overrides: Partial<RateLimitView> = {}): RateLimitView {
  return {
    status: "allowed",
    observed_ms: NOW - 60_000,
    resets_ms: null,
    stale: false,
    overage_in_use: false,
    fallback_available: false,
    ...overrides,
  };
}

const weekly = window({ label: "Weekly", used_percent: 62, resets_ms: NOW + 3 * DAY });
const oldWeekly = { ...weekly, observed_ms: NOW - 120_000 };
const oldFiveHour = window({ observed_ms: NOW - 120_000 });
const unifiedDetails = rateLimit({
  status: "allowed_warning",
  representative_claim: "seven_day",
  resets_ms: NOW + 3 * DAY,
  overage_status: "rejected",
  overage_disabled_reason: "spend_limit_reached",
  overage_resets_ms: NOW + 5 * DAY,
  thresholds: [{ window: "7d", surpassed_percent: 80 }],
  overage_period_monthly_percent: 24,
  overage_period_channel_percent: 12,
  grace_5h_percent: 0,
  grace_7d_percent: 2.5,
  fallback_available: true,
  upgrade_paths: ["usage_tier"],
});

/** Provider readings, not plan-derived window defaults. Used by unit, render and visual smoke checks. */
export const CLAUDE_QUOTA_CASES: Record<string, AccountQuotaView[]> = {
  VerifiedUltra: [account({ windows: [weekly] })],
  UnverifiedUltra: [account({ windows: [window(), weekly] })],
  Max: [account({ plan: "default_claude_max_5x", windows: [window(), weekly] })],
  IdleFiveHour: [account({ windows: [window({ used_percent: 0, resets_ms: null }), weekly] })],
  TeamMax: [account({ plan: "Team · default_claude_max_5x", windows: [window(), weekly] })],
  TeamUltra: [account({ plan: "Team · default_claude_max_20x", windows: [weekly] })],
  ConsumerNames: [
    "default_claude_free",
    "default_claude_pro",
    "default_claude_max_5x",
    "default_claude_max_20x",
    "max",
    "ultra",
  ].map((plan, index) =>
    account({
      account_id: `consumer-${index}`,
      account_label: `Consumer account ${index + 1}`,
      plan,
      windows: [weekly],
    }),
  ),
  NewerViewDropsFiveHour: [
    account({
      account_id: "shared",
      windows: [
        oldFiveHour,
        oldWeekly,
        window({ label: "Weekly · Overage included", observed_ms: NOW - 120_000 }),
      ],
    }),
    account({ account_id: "shared", windows: [weekly] }),
  ],
  EqualNewestDropsFiveHour: [
    account({ account_id: "shared", windows: [oldFiveHour, weekly], rate_limit: rateLimit() }),
    account({ account_id: "shared", windows: [weekly], rate_limit: rateLimit() }),
  ],
  FiveHourReturns: [
    account({ account_id: "shared", windows: [oldWeekly] }),
    account({ account_id: "shared", windows: [window(), weekly] }),
  ],
  RenamedPlan: [account({ windows: [oldWeekly] }), account({ plan: "ultra", windows: [weekly] })],
  UnifiedCurrent: [account({ windows: [], rate_limit: unifiedDetails })],
  UnifiedStale: [
    account({ windows: [], rate_limit: { ...unifiedDetails, observed_ms: NOW - HOUR } }),
  ],
  UsageLimited: [
    account({
      windows: [weekly],
      rate_limit: rateLimit({ status: "rejected", resets_ms: NOW + HOUR }),
    }),
  ],
  UsageOnlyWindows: [
    account({
      windows: [
        window({ label: "session" }),
        window({ label: "weekly_all" }),
        window({ label: "Weekly · Opus" }),
        weekly,
      ],
    }),
  ],
  Empty: [account({ windows: [], rate_limit: null })],
};

export function overview(overrides: Partial<UsageOverview> = {}): UsageOverview {
  return {
    totals: totals(40),
    plan_savings: NO_SAVINGS,
    quota: [account()],
    freshness: [],
    ...overrides,
  };
}

export const row = (
  key: string,
  label: string,
  requests: number,
  overrides: Partial<UsageTotals> = {},
): UsageRow => ({
  key,
  label,
  totals: totals(requests, overrides),
});

export const point = (
  start_ms: number,
  requests: number,
  overrides: Partial<UsageTotals> = {},
): UsagePoint => ({
  start_ms,
  totals: totals(requests, overrides),
});
