import type {
  LiveState,
  StatusChip,
  SubagentInfo,
  UsageTotals,
} from "@melonsmasher/noli-contracts";

import { sessionCostParts, sessionCostSummary, sessionStatistics } from "./session";
import { totals, usd } from "./__fixtures__/usage";

function statuses(values: Record<string, number | boolean | string>): StatusChip[] {
  return Object.entries(values).map(([key, value]) => ({
    key: `noli.${key}`,
    text: String(value),
  }));
}

// Desktop `session-cost.test.ts` fixtures.
const root = statuses({
  "cost-total": 16.79,
  "cost-task-results": 4.91,
  "cost-subagents": 4.91,
  "cost-advisors": 4.27,
  "cost-subscription": false,
  "cost-advisor-subscription": false,
});

describe("OMP-native cost decomposition (desktop parity)", () => {
  it("splits completed task results out once; root advisors are a third part", () => {
    const parts = sessionCostParts({ statuses: root });
    expect(parts.main).toBeCloseTo(11.88, 12);
    expect(parts.subagents).toBe(4.91);
    expect(parts.advisors).toBe(4.27);
  });

  it.each([
    [2.5, 1, 4, 1.5, 4],
    [2.5, 1, 0.25, 1.5, 1],
    [2.5, 1, 1, 1.5, 1],
    [0.25, 1, 1, 0, 1],
    [0, 0, 0, 0, 0],
  ])(
    "total %s task floor %s tree %s yields own %s agents %s",
    (total, tasks, tree, main, agents) => {
      const parts = sessionCostParts({
        statuses: statuses({
          "cost-total": total,
          "cost-task-results": tasks,
          "cost-subagents": tree,
          "cost-advisors": 0,
        }),
      });
      expect([parts.main, parts.subagents, parts.advisors]).toEqual([main, agents, 0]);
    },
  );

  it("a focused child uses its own inputs, never root metrics", () => {
    const parts = sessionCostParts({
      statuses: root,
      childSelected: true,
      selectedAgent: {
        id: "worker",
        agent: "Worker",
        cost_total: 1.75,
        cost_task_results: 0.5,
        cost_advisors: 0.125,
        cost_subscription: true,
        cost_advisor_subscription: false,
      },
    });
    expect(parts).toEqual({
      main: 1.25,
      subagents: 0.5,
      advisors: 0.125,
      subscription: true,
      advisorSubscription: false,
      scope: "Selected agent Worker",
    });
  });

  it.each(["", " ", "NaN", "Infinity", "-1", "0x10", "null", "true", "1.2 USD"])(
    "invalid metric %j stays unknown instead of zero",
    (text) => {
      const parts = sessionCostParts({
        statuses: statuses({
          "cost-total": text,
          "cost-task-results": text,
          "cost-subagents": text,
          "cost-advisors": text,
        }),
      });
      expect([parts.main, parts.subagents, parts.advisors]).toEqual([null, null, null]);
    },
  );

  it("combines main, agents and advisors once", () => {
    const summary = sessionCostSummary(sessionCostParts({ statuses: root }));
    expect(summary.api.usd).toBeCloseTo(21.06, 12);
    expect(summary.plan.usd).toBe(0);
  });

  it("missing native cost never becomes a confirmed zero", () => {
    const summary = sessionCostSummary(sessionCostParts({ statuses: [] }));
    expect(summary.total.completeness).toBe("unknown");
  });

  it("a Gateway-managed child never borrows the root's ledger", () => {
    const ledger = {
      api_charges_usd: usd(2.15),
      subscription_value_usd: usd(3.44, "estimated", "unknown"),
    } as UsageTotals;
    const rootSummary = sessionCostSummary(sessionCostParts({ gatewayManaged: true }), ledger);
    expect(rootSummary.total.usd).toBeCloseTo(5.59, 12);
    const child = sessionCostSummary(
      sessionCostParts({ gatewayManaged: true, childSelected: true }),
      ledger,
    );
    expect(child.total.usd).toBeNull();
  });
});

function live(overrides: Partial<LiveState> = {}): LiveState {
  return {
    capabilities: [],
    process: "live",
    queue: { items: [], revision: 0 } as unknown as LiveState["queue"],
    running_tools: [],
    statuses: [
      ...root,
      { key: "noli.context-limit", text: "160000" },
      { key: "noli.throughput", text: "42.5" },
    ],
    subagents: [],
    widgets: [],
    session: {
      activity: "idle",
      context: { tokens: 50_000, window: 200_000, percent: 25 },
      model: { id: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
      thinking: "high",
      tokens_per_second: 30,
    } as LiveState["session"],
    ...overrides,
  };
}

const child = {
  id: "c1",
  agent: "Explorer",
  model: "anthropic/claude-sonnet-5",
  effort: "low",
  cost: 0,
  cost_total: 0.4,
  cost_task_results: 0,
  cost_advisors: 0,
  cost_subscription: false,
  duration_ms: 1000,
  status: "running",
  tokens: 0,
  tool_count: 0,
  live: true,
  tokens_per_second: 12,
} satisfies SubagentInfo;

describe("Session sheet statistics", () => {
  it("matches the root's bottom-bar figures", () => {
    const stats = sessionStatistics({
      live: live(),
      child: null,
      childSelected: false,
      ledger: null,
    });
    expect(stats.cost.total.usd).toBeCloseTo(21.06, 12);
    expect(stats.costDetail).toBe("API = $21.06 / Plan = $0.00");
    expect(stats.tokensPerSecond).toBe(42.5);
    expect(stats.context).toEqual({ tokens: 50_000, window: 200_000, percent: 25 });
    expect(stats.compaction?.label).toBe("Auto-compaction · 160K tokens (80.0%)");
    expect(stats.model.label).toBe("Claude Opus 5.5");
    expect(stats.effortLabel).toBe("High");
  });

  it("shows the child's own values and never adds them to the parent's", () => {
    const stats = sessionStatistics({ live: live(), child, childSelected: true, ledger: null });
    expect(stats.cost.total.usd).toBeCloseTo(0.4, 12);
    expect(stats.tokensPerSecond).toBe(12);
    expect(stats.context).toBeNull();
    expect(stats.compaction).toBeNull();
    expect(stats.effortLabel).toBe("Low");
    expect(stats.scope).toBe("Selected agent Explorer");
  });

  it("says when the Gateway ledger's cost leaves some costs out", () => {
    const base = live();
    const stats = sessionStatistics({
      live: {
        ...base,
        session: { ...base.session!, model: { ...base.session!.model!, id: "noli-opus" } },
      },
      child: null,
      childSelected: false,
      ledger: totals(3, { api_charges_usd: usd(0.5, "partial") }),
    });
    expect(stats.costDetail).toBe("API = $0.50 / Plan = $0.06\nSome costs aren't known yet");
  });

  it("an open child without values stays unavailable rather than inheriting the parent", () => {
    const stats = sessionStatistics({
      live: live(),
      child: null,
      childSelected: true,
      ledger: totals(3),
    });
    expect(stats.cost.total.usd).toBeNull();
    expect(stats.tokensPerSecond).toBeNull();
    expect(stats.model.label).toBe("Model unavailable");
    expect(stats.effortLabel).toBe("Unavailable");
  });

  it("a stopped process reports no effort", () => {
    expect(
      sessionStatistics({
        live: live({ process: "stopped" as LiveState["process"] }),
        child: null,
        childSelected: false,
        ledger: null,
      }).effort,
    ).toBeNull();
  });
});
