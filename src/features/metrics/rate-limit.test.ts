import type { QuotaWindowView, RateLimitView } from "@melonsmasher/noli-contracts";

import {
  claudeSubscription,
  claudeWindows,
  percentLabel,
  rateLimitSummary,
  statusLabel,
  usageLimited,
  windowLabel,
} from "./rate-limit";

// Desktop `rate-limit.test.ts` fixtures, verbatim values.
const observed = 1_791_692_740_129;
const view = (overrides: Partial<RateLimitView> = {}): RateLimitView => ({
  status: "allowed_warning",
  resets_ms: observed + 3_600_000,
  fallback_available: false,
  representative_claim: "five_hour",
  overage_in_use: false,
  observed_ms: observed,
  stale: false,
  ...overrides,
});
const window = (label: string, overrides: Partial<QuotaWindowView> = {}): QuotaWindowView => ({
  label,
  used_percent: 10,
  resets_ms: null,
  observed_ms: observed,
  stale: false,
  ...overrides,
});

describe("Claude subscription presentation (desktop parity)", () => {
  it("applies only to Claude subscriptions", () => {
    expect(claudeSubscription("anthropic", "subscription")).toBe(true);
    expect(claudeSubscription("anthropic", "api_key")).toBe(false);
    expect(claudeSubscription("open_ai", "subscription")).toBe(false);
    expect(claudeSubscription(undefined, undefined)).toBe(false);
  });

  it("keeps exactly the four header windows, even idle, and hides the rest", () => {
    const windows = [
      window("5-hour", { used_percent: 0 }),
      window("Weekly", { used_percent: 0, resets_ms: null }),
      window("Weekly · Overage included"),
      window("Extra usage", { used_percent: null }),
      window("session"),
      window("weekly_all"),
      window("Weekly · Opus"),
      window("Weekly · Fable"),
      window("five_hour"),
    ];
    expect(claudeWindows(windows).map((entry) => entry.label)).toEqual([
      "5-hour",
      "Weekly",
      "Weekly · Overage included",
      "Extra usage",
    ]);
    expect(claudeWindows([window("Weekly · Sonnet")])).toEqual([]);
  });

  it("labels windows, claims, statuses and percentages as reported", () => {
    expect(windowLabel("5h")).toBe("5-hour");
    expect(windowLabel("seven_day")).toBe("Weekly");
    expect(windowLabel("7d_oi")).toBe("Weekly · Overage included");
    expect(windowLabel("overage")).toBe("Extra usage");
    expect(windowLabel("seven_day_opus")).toBe("seven day opus");
    expect(statusLabel("allowed")).toBe("Within limits");
    expect(statusLabel("allowed_warning")).toBe("Approaching limit");
    expect(statusLabel("rejected")).toBe("Limit reached");
    expect(statusLabel("queued_for_review")).toBe("queued for review");
    expect(percentLabel(42.56)).toBe("42.6%");
    expect(percentLabel(3)).toBe("3%");
  });
});

describe("rateLimitSummary (desktop parity)", () => {
  it("reports a current snapshot's status, binding window, overage and thresholds", () => {
    const summary = rateLimitSummary(
      view({
        overage_status: "rejected",
        overage_disabled_reason: "out_of_credits",
        thresholds: [{ window: "5h", surpassed_percent: 75 }],
        overage_period_monthly_percent: 42.5,
        grace_7d_percent: 3,
      }),
      observed + 1_000,
    );
    expect(summary.invalid).toBeNull();
    expect(summary.status).toBe("Approaching limit");
    expect(summary.claim).toBe("Binding limit · 5-hour");
    expect(summary.overage).toBe("Extra usage · Limit reached (out of credits)");
    expect(summary.details).toEqual([
      "5-hour warning threshold passed at 75%",
      "Extra usage this month · 42.5%",
      "Weekly grace · 3%",
    ]);
  });

  it("names allowed and rejected statuses", () => {
    expect(rateLimitSummary(view({ status: "allowed" }), observed).status).toBe("Within limits");
    expect(rateLimitSummary(view({ status: "rejected" }), observed).status).toBe("Limit reached");
    const silent = rateLimitSummary(view({ status: null, representative_claim: null }), observed);
    expect([silent.status, silent.claim, silent.overage, silent.details]).toEqual([
      null,
      null,
      null,
      [],
    ]);
  });

  it("reports extra usage in use, and disabled without a reason", () => {
    expect(rateLimitSummary(view({ overage_in_use: true }), observed).overage).toBe(
      "Extra usage · in use",
    );
    expect(
      rateLimitSummary(view({ overage_status: "allowed", overage_in_use: true }), observed).overage,
    ).toBe("Extra usage · Within limits");
    expect(
      rateLimitSummary(
        view({ overage_status: "rejected", overage_disabled_reason: "org_level_disabled" }),
        observed,
      ).overage,
    ).toBe("Extra usage · Limit reached (org level disabled)");
    expect(rateLimitSummary(view({ overage_status: "rejected" }), observed).overage).toBe(
      "Extra usage · Limit reached",
    );
  });

  it("lists every reported detail in order", () => {
    expect(
      rateLimitSummary(
        view({
          thresholds: [
            { window: "5h", surpassed_percent: 75 },
            { window: "7d_oi", surpassed_percent: 90 },
          ],
          overage_period_monthly_percent: 12,
          overage_period_channel_percent: 4.25,
          grace_5h_percent: 1.5,
          grace_7d_percent: 0,
          fallback_available: true,
          upgrade_paths: ["claude_max", "extra_usage"],
        }),
        observed,
      ).details,
    ).toEqual([
      "5-hour warning threshold passed at 75%",
      "Weekly · Overage included warning threshold passed at 90%",
      "Extra usage this month · 12%",
      "Extra usage this channel · 4.3%",
      "5-hour grace · 1.5%",
      "Weekly grace · 0%",
      "Fallback model available",
      "Upgrade · claude max, extra usage",
    ]);
    expect(rateLimitSummary(view({ upgrade_paths: [] }), observed).details).toEqual([]);
  });

  it("never presents a stale, elapsed or future snapshot as current", () => {
    for (const [state, now, reason] of [
      [view(), observed + 900_001, "observation_old"],
      [view({ resets_ms: observed + 10_000 }), observed + 10_000, "reset_elapsed"],
      [view(), observed - 60_001, "observation_future"],
      [view({ stale: true, stale_reason: "reset_elapsed" }), observed, "reset_elapsed"],
      [view({ stale: true }), observed, "unavailable"],
    ] as const) {
      const summary = rateLimitSummary(state, now);
      expect(summary.invalid).toBe(reason);
      expect(summary.status).toBe("Last reported · Approaching limit");
    }
    expect(rateLimitSummary(view(), observed + 900_000).invalid).toBeNull();
    expect(rateLimitSummary(view({ overage_status: "rejected" }), observed + 900_001).overage).toBe(
      "Last reported · Extra usage · Limit reached",
    );
    expect(rateLimitSummary(view({ overage_in_use: true }), observed + 900_001).overage).toBe(
      "Last reported · Extra usage · in use",
    );
    // The binding window and details are not prefixed.
    expect(rateLimitSummary(view(), observed + 900_001).claim).toBe("Binding limit · 5-hour");
  });
});

describe("usageLimited (desktop parity)", () => {
  it("holds for a rejected account until its reported reset passes", () => {
    expect(
      usageLimited(view({ status: "rejected", resets_ms: observed + 10_000 }), observed + 5_000),
    ).toBe(true);
    expect(usageLimited(view({ status: "rejected", resets_ms: null }), observed + 86_400_000)).toBe(
      true,
    );
    expect(usageLimited(view({ status: "rejected", resets_ms: undefined }), observed)).toBe(true);
    expect(
      usageLimited(view({ status: "rejected", resets_ms: observed + 4_000 }), observed + 5_000),
    ).toBe(false);
    expect(
      usageLimited(view({ status: "rejected", resets_ms: observed + 5_000 }), observed + 5_000),
    ).toBe(false);
    expect(
      usageLimited(view({ status: "rejected", resets_ms: observed + 5_001 }), observed + 5_000),
    ).toBe(true);
  });

  it("ignores report age and staleness", () => {
    const old = view({ status: "rejected", resets_ms: observed + 7 * 86_400_000 });
    expect(usageLimited(old, observed + 86_400_000)).toBe(true);
    expect(usageLimited({ ...old, stale: true, stale_reason: "observation_old" }, observed)).toBe(
      true,
    );
  });

  it("is false for other statuses and missing reports", () => {
    expect(
      usageLimited(view({ status: "allowed", resets_ms: observed + 10_000 }), observed + 5_000),
    ).toBe(false);
    expect(usageLimited(view({ status: "allowed_warning" }), observed)).toBe(false);
    expect(usageLimited(view({ status: null }), observed)).toBe(false);
    expect(usageLimited(null, 5_000)).toBe(false);
    expect(usageLimited(undefined, 5_000)).toBe(false);
  });
});
