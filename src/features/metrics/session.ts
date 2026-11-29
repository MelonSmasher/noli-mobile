import type {
  LiveState,
  Money,
  StatusChip,
  SubagentInfo,
  UsageTotals,
} from "@melonsmasher/noli-contracts";
import {
  addMoney,
  compactNumber,
  money,
  partialCostNote,
} from "@melonsmasher/noli-presentation/metrics";

/** OMP status-line cost inputs; never substitute the active-window `session_cost`. */
export type SessionCostMetrics = Pick<
  SubagentInfo,
  | "cost_total"
  | "cost_task_results"
  | "cost_advisors"
  | "cost_subscription"
  | "cost_advisor_subscription"
>;

export interface SessionCostParts {
  readonly main: number | null;
  readonly subagents: number | null;
  readonly advisors: number | null;
  readonly subscription: boolean | null;
  readonly advisorSubscription: boolean | null;
  readonly scope: string;
  readonly gatewayManaged?: boolean;
}

const UNKNOWN: Money = { usd: null, quality: "unknown", completeness: "unknown" };
const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function chip(statuses: readonly StatusChip[], key: string): string | undefined {
  return statuses.find((status) => status.key === key)?.text;
}

function metric(statuses: readonly StatusChip[], key: string): number | null {
  const text = chip(statuses, key)?.trim();
  return text !== undefined && DECIMAL.test(text) ? amount(Number(text)) : null;
}

function flag(statuses: readonly StatusChip[], key: string): boolean | null {
  const text = chip(statuses, key);
  return text === "true" ? true : text === "false" ? false : null;
}

/**
 * OMP's costSummary arithmetic (desktop `session-cost.ts`): completed task
 * results are already in the total; tree spend replaces (never adds to) that
 * floor; the root's advisors are separate. A focused child uses only its own
 * lifetime inputs, never the root's.
 */
export function sessionCostParts(options: {
  statuses?: readonly StatusChip[];
  childSelected?: boolean;
  selectedAgent?: (Pick<SubagentInfo, "id" | "agent"> & SessionCostMetrics) | null;
  gatewayManaged?: boolean;
}): SessionCostParts {
  const statuses = options.statuses ?? [];
  const child = options.childSelected === true;
  const selected = options.selectedAgent ?? null;
  const scope = child
    ? selected
      ? `Selected agent ${selected.agent || selected.id}`
      : "Selected agent unavailable"
    : "Main conversation";
  if (options.gatewayManaged) {
    return {
      main: null,
      subagents: null,
      advisors: null,
      subscription: null,
      advisorSubscription: null,
      scope,
      gatewayManaged: true,
    };
  }
  const total = child ? amount(selected?.cost_total) : metric(statuses, "noli.cost-total");
  const tasks = child
    ? amount(selected?.cost_task_results)
    : metric(statuses, "noli.cost-task-results");
  const tree = child ? tasks : metric(statuses, "noli.cost-subagents");
  return {
    main: total !== null && tasks !== null ? Math.max(0, total - tasks) : null,
    subagents: tasks !== null && tree !== null ? Math.max(tasks, tree) : null,
    advisors: child ? amount(selected?.cost_advisors) : metric(statuses, "noli.cost-advisors"),
    subscription: child
      ? typeof selected?.cost_subscription === "boolean"
        ? selected.cost_subscription
        : null
      : flag(statuses, "noli.cost-subscription"),
    advisorSubscription: child
      ? typeof selected?.cost_advisor_subscription === "boolean"
        ? selected.cost_advisor_subscription
        : null
      : flag(statuses, "noli.cost-advisor-subscription"),
    scope,
  };
}

/**
 * One combined amount including every agent once; API charges and plan value
 * stay apart in the breakdown. A Gateway-managed session reads the thread's
 * ledger totals, which belong to the root only: a selected child never
 * borrows them.
 */
export function sessionCostSummary(
  parts: SessionCostParts,
  ledger?: UsageTotals | null,
): { total: Money; api: Money; plan: Money } {
  if (parts.gatewayManaged) {
    if (!ledger || parts.scope !== "Main conversation")
      return { total: UNKNOWN, api: UNKNOWN, plan: UNKNOWN };
    return {
      total: addMoney(ledger.api_charges_usd, ledger.subscription_value_usd),
      api: ledger.api_charges_usd,
      plan: ledger.subscription_value_usd,
    };
  }
  const observed = (usd: number | null): Money =>
    usd === null ? UNKNOWN : { usd, quality: "estimated", completeness: "complete" };
  let api = observed(0);
  let plan = observed(0);
  for (const [value, subscription] of [
    [parts.main, parts.subscription],
    [parts.subagents, parts.subscription],
    [parts.advisors, parts.advisorSubscription],
  ] as const) {
    if (value === 0) continue;
    if (subscription === true) plan = addMoney(plan, observed(value));
    else if (subscription === false) api = addMoney(api, observed(value));
    else {
      api = addMoney(api, UNKNOWN);
      plan = addMoney(plan, UNKNOWN);
    }
  }
  return { total: addMoney(api, plan), api, plan };
}

const EFFORT_LABEL: Record<string, string> = {
  xhigh: "Extra high",
  auto: "Auto — awaiting resolved effort",
  inherit: "Provider default",
};

export interface ContextMeter {
  readonly tokens: number;
  readonly window: number;
  /** 0..100, clamped. */
  readonly percent: number;
}

export interface SessionStatistics {
  readonly scope: string;
  readonly cost: { total: Money; api: Money; plan: Money };
  /** "API = $1.20 / Plan = $3.40" (desktop bottom-bar breakdown). */
  readonly costDetail: string;
  /** Native output-token throughput, or null when not reported. */
  readonly tokensPerSecond: number | null;
  readonly context: ContextMeter | null;
  /** Auto-compaction marker (`noli.context-limit`), root only. */
  readonly compaction: { tokens: number; percent: number; label: string } | null;
  readonly model: { id: string | null; label: string };
  /** Native resolved effort, never the saved next-turn choice. */
  readonly effort: string | null;
  readonly effortLabel: string;
  /** The cost comes from the Gateway ledger (Noli-managed models), not OMP's own metrics. */
  readonly costFromLedger: boolean;
}

/**
 * The Session sheet's figures, matching desktop `SessionStatistics.svelte`.
 * With a child open, every figure is the child's own (or unavailable); parent
 * and child totals are never summed.
 */
export function sessionStatistics(input: {
  live: LiveState | null;
  child: SubagentInfo | null;
  childSelected: boolean;
  /** This thread's Gateway ledger totals from the live usage stream. */
  ledger: UsageTotals | null;
}): SessionStatistics {
  const { live, child, childSelected, ledger } = input;
  const statuses = live?.statuses ?? [];
  const session = live?.session ?? null;
  const processLive = live?.process === "live";
  const modelId = childSelected ? (child?.model ?? null) : (session?.model?.id ?? null);
  const modelLabel = childSelected
    ? (child?.model ?? "Model unavailable")
    : (session?.model?.name ?? modelId ?? "Model unavailable");
  const gatewayManaged = modelId?.startsWith("noli-") ?? true;
  const parts = sessionCostParts({ statuses, childSelected, selectedAgent: child, gatewayManaged });
  const cost = sessionCostSummary(parts, ledger);

  const effort = childSelected
    ? (child?.effort ?? null)
    : processLive
      ? (session?.thinking ?? null)
      : null;
  const effortLabel = effort
    ? (EFFORT_LABEL[effort] ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`)
    : "Unavailable";

  let context: ContextMeter | null = null;
  if (childSelected) {
    if (child?.context_tokens != null && child.context_window != null && child.context_window > 0) {
      context = {
        tokens: child.context_tokens,
        window: child.context_window,
        percent: clampPercent((child.context_tokens / child.context_window) * 100),
      };
    }
  } else if (session?.context) {
    context = { ...session.context, percent: clampPercent(session.context.percent) };
  }

  let compaction: SessionStatistics["compaction"] = null;
  const limit = chip(statuses, "noli.context-limit");
  if (
    !childSelected &&
    context &&
    context.window > 0 &&
    limit !== undefined &&
    /^\d+$/.test(limit)
  ) {
    const tokens = Number(limit);
    const percent = (tokens / context.window) * 100;
    if (tokens > 0 && percent > 0 && percent <= 100) {
      compaction = {
        tokens,
        percent,
        label: `Auto-compaction · ${compactNumber(tokens).toUpperCase()} tokens (${percent.toFixed(1)}%)`,
      };
    }
  }

  const throughput = metric(statuses, "noli.throughput");
  const tokensPerSecond = childSelected
    ? processLive && child?.live
      ? (child.tokens_per_second ?? null)
      : null
    : (throughput ?? session?.tokens_per_second ?? null);

  return {
    scope: parts.scope,
    cost,
    costDetail: [
      `API = ${money(cost.api)} / Plan = ${money(cost.plan)}`,
      partialCostNote(cost.total),
    ]
      .filter(Boolean)
      .join("\n"),
    tokensPerSecond,
    context,
    compaction,
    model: { id: modelId, label: modelLabel },
    effort,
    effortLabel,
    costFromLedger: gatewayManaged,
  };
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}
