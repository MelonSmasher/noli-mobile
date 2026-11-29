import { money, tokens, totalCost } from "@melonsmasher/noli-presentation/metrics";

import { costOrder, moneyBar, tokenBar, tokenComposition, usageOrder } from "./breakdown";
import { costFigures } from "./costs";
import { fleetOrder, fleetTotals, machineColors, ribbonSegments, ribbonShares } from "./fleet";
import { accountPlanLabel, agoText, lastKnown, latency, multiplier } from "./format";
import { mobileColorsFor, variantFor, BUNDLED_THEME } from "../../ui/theme";
import { NO_SAVINGS, NOW, row, tok, totals, usd } from "./__fixtures__/usage";

const colors = mobileColorsFor(variantFor(BUNDLED_THEME, "dark"));

describe("presentation formatting parity", () => {
  it("shows — for unknown amounts and a zero that is not complete", () => {
    expect(money(usd(null, "unknown", "unknown"))).toBe("—");
    expect(money(usd(0, "reported", "partial"))).toBe("—");
    expect(money(usd(0))).toBe("$0.00");
    expect(tokens(tok(null, "unknown", "unknown"))).toBe("—");
  });

  it("formats latency, multipliers and ages without inventing values", () => {
    expect(latency(null)).toBe("—");
    expect(latency(2400)).toBe("2.4s");
    expect(multiplier(null)).toBe("—");
    expect(multiplier(10)).toBe("10.0×");
    expect(agoText(NOW - 30_000, NOW)).toBe("just now");
    expect(agoText(NOW - 5 * 60_000, NOW)).toBe("5m ago");
    expect(lastKnown(NOW - 5 * 60_000, NOW)).toBe("Last known · 5 min ago");
  });

  it("uses Anthropic's current consumer names: Free, Pro, Max, Ultra", () => {
    for (const [plan, label] of [
      ["default_claude_free", "Free"],
      ["default_claude_pro", "Pro"],
      ["default_claude_max_5x", "Max"],
      ["default_claude_max_20x", "Ultra"],
      ["default_claude_max", "Max"],
      ["default_claude_ultra", "Ultra"],
      ["DEFAULT_CLAUDE_ULTRA", "Ultra"],
      ["claude_max_5x", "Max"],
      ["claude_max_20x", "Ultra"],
      // Plain subscription strings and the server's has_claude_max/has_claude_pro fallbacks.
      ["free", "Free"],
      ["pro", "Pro"],
      ["max", "Max"],
      ["ultra", "Ultra"],
      ["Max", "Max"],
      ["Pro", "Pro"],
    ] as const) {
      expect(accountPlanLabel(plan, "subscription")).toBe(label);
    }
  });

  it("keeps Team and Enterprise names and shows the renamed usage and seat tiers", () => {
    for (const [plan, label] of [
      ["Team · team_tier_1 · default_claude_max_5x", "Team · Seat tier 1 · Max usage tier"],
      ["Team · team_tier_1 · default_claude_max_20x", "Team · Seat tier 1 · Ultra usage tier"],
      ["Team · default_claude_ultra", "Team · Ultra usage tier"],
      ["Team · default_claude_max", "Team · Max usage tier"],
      ["Enterprise · default_claude_max_5x", "Enterprise · Max usage tier"],
      ["Enterprise · default_claude_max_20x", "Enterprise · Ultra usage tier"],
      ["Enterprise · default_claude_ultra", "Enterprise · Ultra usage tier"],
      [
        "Enterprise · team_tier_4 · default_claude_max_5x",
        "Enterprise · Seat tier 4 · Max usage tier",
      ],
      ["Team", "Team"],
      ["Enterprise", "Enterprise"],
      ["default_claude_team", "Team"],
      ["default_claude_enterprise", "Enterprise"],
      ["team_tier_3", "Seat tier 3"],
    ] as const) {
      expect(accountPlanLabel(plan, "subscription")).toBe(label);
    }
  });

  it("preserves unreported and other tiers and never infers one", () => {
    expect(accountPlanLabel(null, "subscription")).toBe("Subscription · tier not reported");
    expect(accountPlanLabel("", "subscription")).toBe("Subscription · tier not reported");
    expect(accountPlanLabel("default_claude_ai", "subscription")).toBe(
      "Subscription · tier not reported",
    );
    expect(accountPlanLabel("default_claude_ai")).toBe("Tier not reported");
    expect(accountPlanLabel(undefined, "api_key")).toBe("Tier not reported");
    expect(accountPlanLabel("default_claude_max_10x")).toBe("Max 10x");
    expect(accountPlanLabel("Team · default_claude_max_10x")).toBe("Team · 10x usage tier");
    expect(accountPlanLabel("plus")).toBe("Plus");
    expect(accountPlanLabel("api_key")).toBe("API Key");
  });
});

describe("fleet ribbon", () => {
  const rows = [
    row("srv-b", "Laptop", 2),
    row("srv-a", "Workstation", 10),
    row("srv-c", "Idle", 0),
  ];

  it("orders machines by tokens and drops machines without consumption", () => {
    expect(fleetOrder(rows).map((r) => r.key)).toEqual(["srv-a", "srv-b"]);
  });

  it("never merges machines with the same label", () => {
    const twins = fleetOrder([row("srv-1", "mac", 1), row("srv-2", "mac", 1)]);
    expect(twins.map((r) => r.key)).toEqual(["srv-1", "srv-2"]);
    expect(machineColors(twins, colors).size).toBe(2);
  });

  it("totals the fleet and splits shares over known amounts only", () => {
    const order = fleetOrder([
      ...rows,
      row("srv-d", "Unknown cost", 5, { api_charges_usd: usd(null, "unknown", "unknown") }),
    ]);
    const fleet = fleetTotals(order);
    expect({
      ...fleet,
      api: Number(fleet.api.toFixed(6)),
      plan: Number(fleet.plan.toFixed(6)),
    }).toEqual({
      tokens: 17 * 3600,
      requests: 17,
      api: 0.12,
      plan: 0.34,
    });
    const segments = ribbonSegments(order, "api", machineColors(order, colors));
    const { shares, unknown } = ribbonShares(segments);
    expect(unknown).toBe(1);
    expect(shares.map((share) => [share.segment.key, Number(share.share.toFixed(4))])).toEqual([
      ["srv-a", 0.8333],
      ["srv-b", 0.1667],
    ]);
    expect(segments.find((segment) => segment.key === "srv-d")?.text).toBe("—");
  });

  it("gives each machine a theme colour", () => {
    const order = fleetOrder(rows);
    expect([...machineColors(order, colors).values()]).toEqual([colors.accent, colors.info]);
  });
});

describe("breakdowns", () => {
  const rows = [
    row("a", "Alpha", 5, { api_charges_usd: usd(0.01) }),
    row("b", "Beta", 9, { api_charges_usd: usd(0.5) }),
    row("c", "Gamma", 9, { attempts: 12 }),
  ];

  it("ranks usage by requests then attempts and costs by API charges", () => {
    expect(usageOrder(rows).map((r) => r.key)).toEqual(["c", "b", "a"]);
    expect(costOrder(rows).map((r) => r.key)).toEqual(["b", "c", "a"]);
  });

  it("hatches unavailable bars and marks approximate ones", () => {
    expect(moneyBar(usd(null, "unknown", "unknown"), 1)).toEqual({
      fraction: 0,
      unavailable: true,
      approximate: true,
    });
    expect(moneyBar(usd(0.5, "estimated"), 1)).toEqual({
      fraction: 0.5,
      unavailable: false,
      approximate: true,
    });
    expect(tokenBar(totals(1), 7200)).toEqual({
      fraction: 0.5,
      unavailable: false,
      approximate: false,
    });
  });

  it("splits token composition over known tokens only", () => {
    const composition = tokenComposition(
      totals(1, { cache_write: tok(null, "unknown", "unknown") }),
    );
    expect(composition.meaningful).toBe(true);
    expect(composition.complete).toBe(false);
    expect(composition.parts.map((part) => part.share && Number(part.share.toFixed(3)))).toEqual([
      0.286,
      0.143,
      0.571,
      null,
    ]);
  });
});

describe("costs", () => {
  it("headlines API charges plus plan usage while keeping the parts separate", () => {
    const figures = costFigures(totals(100), NO_SAVINGS, null);
    expect(money(figures.total)).toBe("$3.00");
    expect(money(figures.api)).toBe("$1.00");
    expect(money(figures.plan)).toBe("$2.00");
    expect(figures.multiplier).toBeNull();
    expect(money(totalCost(totals(100)))).toBe("$3.00");
  });

  it("names the plans that need a price and leaves cost and multiplier unavailable", () => {
    const figures = costFigures(
      totals(100),
      {
        ...NO_SAVINGS,
        accounts: 2,
        api_equivalent_usd: usd(200),
        configured_plan_cost_usd: null,
        value_ratio: null,
        missing_price_accounts: ["Claude Max (sam@example.com)"],
        uses_fleet_prices: false,
      },
      { key: "srv-a", label: "Workstation" },
    );
    expect(figures.planCost).toBe("—");
    expect(figures.multiplier).toBe("—");
    expect(figures.missingPrice).toBe(
      "Set Monthly plan cost (USD) for Claude Max (sam@example.com) on desktop in Settings → Models & accounts → Workstation.",
    );
  });

  it("reports the multiplier from the server's prorated plan cost", () => {
    const figures = costFigures(
      totals(1),
      {
        ...NO_SAVINGS,
        accounts: 1,
        api_equivalent_usd: usd(200),
        configured_plan_cost_usd: 20,
        value_ratio: 10,
      },
      null,
    );
    expect([figures.planCost, figures.multiplier, money(figures.plan)]).toEqual([
      "$20.00",
      "10.0×",
      "$200.00",
    ]);
  });
});
