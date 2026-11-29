import type {
  AccountQuotaView,
  QuotaWindowView,
  RateLimitView,
} from "@melonsmasher/noli-contracts";

import {
  distinctAccounts,
  quotaEstimate,
  quotaFreshness,
  quotaInvalidReason,
  quotaReset,
  reportedCredits,
} from "./quota";
import { HOUR, NOW, account, window as quotaWindow } from "./__fixtures__/usage";

// Desktop `quota-validity.test.ts` fixtures, verbatim values.
const observed = 1_791_692_740_129;
const window = (overrides: Partial<QuotaWindowView> = {}): QuotaWindowView => ({
  label: "Secondary",
  used_percent: 0,
  resets_ms: observed + 3_600_000,
  observed_ms: observed,
  stale: false,
  ...overrides,
});

describe("quota validity (desktop parity)", () => {
  it("a recent zero-countdown report is expired, not old, even with a lagging clock", () => {
    const secondary = window({ resets_ms: observed, stale: true, stale_reason: "reset_elapsed" });
    expect(quotaInvalidReason(secondary, observed - 30_000)).toBe("reset_elapsed");
    expect(quotaInvalidReason(secondary, observed + 1_000)).toBe("reset_elapsed");
    expect(quotaInvalidReason(window({ resets_ms: observed }), observed - 30_000)).toBe(
      "reset_elapsed",
    );
  });

  it("a current snapshot becomes invalid at reset or after fifteen minutes without a new one", () => {
    const short = window({ resets_ms: observed + 10_000 });
    expect(quotaInvalidReason(short, observed + 9_999)).toBeNull();
    expect(quotaInvalidReason(short, observed + 10_000)).toBe("reset_elapsed");
    expect(quotaInvalidReason(window(), observed + 900_000)).toBeNull();
    expect(quotaInvalidReason(window(), observed + 900_001)).toBe("observation_old");
  });

  it("clock skew and old-report reasons take precedence over an elapsed reset", () => {
    const elapsed = window({ resets_ms: observed });
    expect(quotaInvalidReason(elapsed, observed - 60_000)).toBe("reset_elapsed");
    expect(quotaInvalidReason(elapsed, observed - 60_001)).toBe("observation_future");
    expect(quotaInvalidReason(elapsed, observed + 900_001)).toBe("observation_old");
    expect(
      quotaInvalidReason(window({ stale: true, stale_reason: "observation_future" }), observed),
    ).toBe("observation_future");
    expect(
      quotaInvalidReason(window({ stale: true, stale_reason: "observation_old" }), observed),
    ).toBe("observation_old");
  });

  it("authoritative invalidation survives other clocks, and a valid report clears it", () => {
    expect(
      quotaInvalidReason(window({ stale: true, stale_reason: "reset_elapsed" }), observed),
    ).toBe("reset_elapsed");
    expect(quotaInvalidReason(window({ stale: true }), observed)).toBe("unavailable");
    expect(
      quotaInvalidReason(window({ used_percent: null, resets_ms: null }), observed),
    ).toBeNull();
    expect(quotaInvalidReason(window(), observed)).toBeNull();
  });

  it("ages Claude's rate-limit state under the same rules as a window", () => {
    const state: RateLimitView = {
      status: "allowed",
      fallback_available: false,
      overage_in_use: false,
      observed_ms: observed,
      resets_ms: observed + 3_600_000,
      stale: false,
    };
    expect(quotaInvalidReason(state, observed)).toBeNull();
    expect(quotaInvalidReason(state, observed + 900_001)).toBe("observation_old");
    expect(quotaInvalidReason(state, observed - 60_001)).toBe("observation_future");
    expect(quotaInvalidReason({ ...state, resets_ms: observed }, observed)).toBe("reset_elapsed");
    expect(quotaInvalidReason({ ...state, stale: true }, observed)).toBe("unavailable");
    expect(
      quotaInvalidReason({ ...state, stale: true, stale_reason: "observation_old" }, observed),
    ).toBe("observation_old");
  });
});

describe("quota card text", () => {
  it("shows reset and freshness for a current window", () => {
    const current = quotaWindow({ depletion_ms: NOW + HOUR });
    expect(quotaReset(current, null, NOW)).toBe("Provider reset · Resets in 2h 0m");
    expect(quotaEstimate(current, null, NOW)).toBe("Estimated depletion in 1h 0m");
    expect(quotaFreshness(current, null, NOW)).toBe("Reported 1m ago");
  });

  it("a stale observation shows its age and never an estimate or zero", () => {
    const stale = quotaWindow({ observed_ms: NOW - 2 * HOUR });
    const reason = quotaInvalidReason(stale, NOW);
    expect(reason).toBe("observation_old");
    expect(quotaEstimate(stale, reason, NOW)).toBe(
      "Estimate unavailable · observation older than 15m",
    );
    expect(quotaFreshness(stale, reason, NOW)).toBe("Stale observation · Reported 2h ago");
  });

  it("unknown usage is unavailable, not zero, and full windows are exhausted", () => {
    expect(quotaEstimate(quotaWindow({ used_percent: null }), null, NOW)).toBe(
      "Estimate unavailable · usage not reported",
    );
    expect(quotaEstimate(quotaWindow({ used_percent: 100 }), null, NOW)).toBe("Exhausted");
    expect(quotaEstimate(quotaWindow({ burn_rate_percent_per_hour: 0 }), null, NOW)).toBe(
      "No measurable burn",
    );
    expect(quotaEstimate(quotaWindow({ burn_rate_percent_per_hour: null }), null, NOW)).toBe(
      "Estimate unavailable · insufficient history",
    );
  });

  it("classifies a reset arriving before depletion from the measured rate", () => {
    // 40 % used at 10 %/h runs out in 6 h; the reset is in 2 h.
    expect(quotaEstimate(quotaWindow(), null, NOW)).toBe("Resets before estimated depletion");
  });
});

const MINUTE = 60_000;
const rateLimit = (observed_ms: number, overrides: Partial<RateLimitView> = {}): RateLimitView => ({
  status: "allowed",
  fallback_available: false,
  overage_in_use: false,
  observed_ms,
  stale: false,
  ...overrides,
});
const labels = (view: AccountQuotaView) => view.windows.map((w) => [w.label, w.used_percent]);
const deepFreeze = <T>(value: T): T => {
  for (const child of Object.values(value as object)) {
    if (child && typeof child === "object") deepFreeze(child);
  }
  return Object.freeze(value);
};

describe("shared accounts", () => {
  it("other providers count a shared account once and keep each window's newest observation", () => {
    const codex = {
      provider: "open_ai",
      provider_label: "OpenAI",
      account_label: "Codex Pro",
    } as const;
    const older = account({
      ...codex,
      windows: [quotaWindow({ label: "5-hour", used_percent: 30, observed_ms: NOW - 5 * MINUTE })],
    });
    const newer = account({
      ...codex,
      windows: [
        quotaWindow({ label: "5-hour", used_percent: 45 }),
        quotaWindow({ label: "Weekly", used_percent: 12 }),
      ],
    });
    const other = account({ ...codex, account_label: "work@example.com" });
    const cards = distinctAccounts([older, newer, other]);
    expect(cards).toHaveLength(2);
    expect(labels(cards[0]!)).toEqual([
      ["5-hour", 45],
      ["Weekly", 12],
    ]);
  });

  it("other providers union windows and credits by label without mutating the reports", () => {
    const gemini = { provider: "gemini", provider_label: "Gemini", kind: "api_key" } as const;
    const first = deepFreeze(
      account({
        ...gemini,
        windows: [
          quotaWindow({ label: "Daily", used_percent: 10, observed_ms: NOW - MINUTE }),
          quotaWindow({ label: "Monthly", used_percent: 50, observed_ms: NOW - 9 * MINUTE }),
        ],
        credits: [
          { label: "Credits", balance: 5, observed_ms: NOW, stale: false, unit: "USD" },
          { label: "Grants", balance: 1, observed_ms: NOW - 9 * MINUTE, stale: false, unit: "USD" },
        ],
      }),
    );
    const second = deepFreeze(
      account({
        ...gemini,
        windows: [
          quotaWindow({ label: "Monthly", used_percent: 55, observed_ms: NOW - 2 * MINUTE }),
          quotaWindow({ label: "Daily", used_percent: 8, observed_ms: NOW - 3 * MINUTE }),
        ],
        credits: [
          { label: "Grants", balance: 2, observed_ms: NOW - MINUTE, stale: false, unit: "USD" },
        ],
      }),
    );
    const before = structuredClone([first, second]);
    const [card] = distinctAccounts([first, second]);
    expect(labels(card!)).toEqual([
      ["Daily", 10],
      ["Monthly", 55],
    ]);
    expect(card!.credits!.map((c) => [c.label, c.balance])).toEqual([
      ["Credits", 5],
      ["Grants", 2],
    ]);
    expect([first, second]).toEqual(before);
  });

  it("never sums duplicate windows", () => {
    const cards = distinctAccounts([account(), account()]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.windows).toHaveLength(1);
    expect(cards[0]!.windows[0]!.used_percent).toBe(40);
  });
});

describe("Claude subscription snapshots", () => {
  const fiveHour = (observed_ms: number, used_percent = 40) =>
    quotaWindow({ label: "5-hour", used_percent, observed_ms });
  const weekly = (observed_ms: number, used_percent = 20) =>
    quotaWindow({ label: "Weekly", used_percent, observed_ms });
  const overage = (observed_ms: number) =>
    quotaWindow({ label: "Weekly · Overage included", used_percent: 70, observed_ms });

  it("a newer Weekly-only report replaces the whole older snapshot", () => {
    const older = account({
      windows: [fiveHour(NOW - 10 * MINUTE), overage(NOW - 10 * MINUTE), weekly(NOW - 10 * MINUTE)],
    });
    const newer = account({ windows: [weekly(NOW - MINUTE, 22)] });
    for (const order of [
      [older, newer],
      [newer, older],
    ]) {
      const cards = distinctAccounts(order);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toBe(newer);
      expect(labels(cards[0]!)).toEqual([["Weekly", 22]]);
    }
  });

  it("the 5-hour window returns once the newest report carries it", () => {
    const weeklyOnly = account({ windows: [weekly(NOW - 5 * MINUTE)] });
    const full = account({ windows: [fiveHour(NOW - MINUTE, 41), weekly(NOW - MINUTE, 21)] });
    expect(labels(distinctAccounts([weeklyOnly, full])[0]!)).toEqual([
      ["5-hour", 41],
      ["Weekly", 21],
    ]);
  });

  it("rate-limit observations count as evidence of freshness", () => {
    const windowsOnly = account({ windows: [fiveHour(NOW - 5 * MINUTE, 90)], rate_limit: null });
    const headers = account({
      windows: [fiveHour(NOW - 10 * MINUTE, 10)],
      rate_limit: rateLimit(NOW - MINUTE, { status: "rejected" }),
    });
    const headersOnly = account({ windows: [], rate_limit: rateLimit(NOW, { status: "allowed" }) });
    expect(distinctAccounts([windowsOnly, headers])[0]).toBe(headers);
    expect(distinctAccounts([headers, windowsOnly])[0]).toBe(headers);
    const [latest] = distinctAccounts([headers, headersOnly, windowsOnly]);
    expect(latest).toBe(headersOnly);
    expect(latest!.windows).toEqual([]);
    expect(latest!.rate_limit!.status).toBe("allowed");
  });

  it("credits come only from the chosen snapshot, never a competing one", () => {
    const extra = {
      label: "Extra usage",
      used: 500,
      limit: 10_000,
      observed_ms: NOW,
      stale: false,
      unit: "USD cents",
    };
    const olderWithCredits = account({ windows: [fiveHour(NOW - 10 * MINUTE)], credits: [extra] });
    const newer = account({ windows: [fiveHour(NOW - MINUTE)] });
    const [card] = distinctAccounts([olderWithCredits, newer]);
    expect(card).toBe(newer);
    expect(card!.credits).toBeUndefined();
    const newerCredits = account({
      windows: [fiveHour(NOW)],
      credits: [{ ...extra, used: 700 }],
    });
    expect(distinctAccounts([olderWithCredits, newerCredits])[0]!.credits).toEqual([
      { ...extra, used: 700 },
    ]);
  });

  it.each(["old first", "fresh first"])(
    "equal newest evidence discards older leftover windows (%s)",
    (order) => {
      const older = account({
        account_id: "shared",
        windows: [fiveHour(NOW - 10 * MINUTE), overage(NOW - 10 * MINUTE), weekly(NOW)],
        rate_limit: rateLimit(NOW),
      });
      const current = account({
        account_id: "shared",
        windows: [weekly(NOW)],
        rate_limit: rateLimit(NOW),
      });
      const cards = distinctAccounts(order === "old first" ? [older, current] : [current, older]);
      expect(cards).toEqual([current]);
      expect(labels(cards[0]!)).toEqual([["Weekly", 20]]);
    },
  );

  it("equal window evidence prefers the view with newer rate-limit state", () => {
    const older = account({
      windows: [weekly(NOW)],
      rate_limit: rateLimit(NOW - 10 * MINUTE, { status: "rejected" }),
    });
    const current = account({
      windows: [weekly(NOW)],
      rate_limit: rateLimit(NOW - MINUTE, { status: "allowed" }),
    });
    expect(distinctAccounts([older, current])).toEqual([current]);
    expect(distinctAccounts([current, older])).toEqual([current]);
  });

  it("an equally fresh duplicate keeps the first report", () => {
    const first = account({ windows: [fiveHour(NOW - MINUTE, 40)] });
    const second = account({ windows: [fiveHour(NOW - MINUTE, 45)] });
    expect(distinctAccounts([first, second])[0]).toBe(first);
    expect(distinctAccounts([second, first])[0]).toBe(second);
  });

  it("a plan rename does not split the card and keeps the raw plan string", () => {
    const before = account({
      plan: "default_claude_max_20x",
      windows: [fiveHour(NOW - 5 * MINUTE)],
    });
    const after = account({ plan: "claude_max_20x_v2", windows: [fiveHour(NOW - MINUTE)] });
    const cards = distinctAccounts([before, after]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.plan).toBe("claude_max_20x_v2");
  });

  it("a stable account id survives a display-name change", () => {
    const before = account({
      account_id: "acct-1",
      account_label: "sam@example.com",
      windows: [fiveHour(NOW - 5 * MINUTE)],
    });
    const after = account({
      account_id: "acct-1",
      account_label: "Sam (Work)",
      windows: [fiveHour(NOW - MINUTE)],
    });
    const cards = distinctAccounts([before, after]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.account_label).toBe("Sam (Work)");
  });

  it("a report without an id joins the sole id known for its labels", () => {
    const legacy = account({ windows: [fiveHour(NOW - 10 * MINUTE)] });
    const current = account({ account_id: "acct-1", windows: [fiveHour(NOW - MINUTE)] });
    for (const order of [
      [legacy, current],
      [current, legacy],
    ]) {
      const cards = distinctAccounts(order);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toBe(current);
    }
    const newerLegacy = account({ windows: [fiveHour(NOW)] });
    expect(distinctAccounts([current, newerLegacy])).toEqual([newerLegacy]);
  });

  it("an id-less report stays separate when its labels match several ids", () => {
    const one = account({ account_id: "acct-1", windows: [fiveHour(NOW - MINUTE, 10)] });
    const two = account({ account_id: "acct-2", windows: [fiveHour(NOW - MINUTE, 20)] });
    const legacy = account({ windows: [fiveHour(NOW, 30)] });
    expect(distinctAccounts([one, legacy, two])).toEqual([one, legacy, two]);
  });

  it("distinct explicit ids never merge, even with identical labels", () => {
    const one = account({ account_id: "acct-1", windows: [fiveHour(NOW - 5 * MINUTE, 10)] });
    const two = account({ account_id: "acct-2", windows: [fiveHour(NOW - MINUTE, 20)] });
    expect(distinctAccounts([one, two])).toEqual([one, two]);
  });

  it("identity keys are namespaced, so an id never collides with labels or another provider", () => {
    const labelled = account({ account_label: "acct-1" });
    const identified = account({ account_id: "acct-1", account_label: "someone@example.com" });
    const otherProvider = account({
      account_id: "acct-1",
      provider: "open_ai",
      provider_label: "OpenAI",
    });
    expect(distinctAccounts([labelled, identified, otherProvider])).toHaveLength(3);
  });
});

it("hides credits nobody reported instead of showing a zero balance", () => {
  expect(
    reportedCredits([
      { label: "Extra usage", observed_ms: NOW, stale: false, unit: "USD" },
      { label: "Credits", balance: 0, observed_ms: NOW, stale: false, unit: "USD" },
    ]).map((credit) => credit.label),
  ).toEqual(["Credits"]);
});
