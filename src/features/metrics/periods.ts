import type {
  Dimension,
  UsageBucket,
  UsageMachines,
  UsageQuery,
} from "@melonsmasher/noli-contracts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Period {
  readonly id: "day" | "week" | "month" | "quarter";
  /** Segment label (T3: 24h / 7d / 30d / 90d). */
  readonly label: string;
  /** Sentence form, desktop's period label. */
  readonly spoken: string;
  readonly ms: number;
  readonly bucket: UsageBucket;
  readonly bucketMs: number;
}

/** Desktop `UsageView.svelte` PERIODS: the range and the series bucket it asks for. */
export const PERIODS: readonly Period[] = [
  { id: "day", label: "24h", spoken: "24 hours", ms: DAY, bucket: "hour", bucketMs: HOUR },
  { id: "week", label: "7d", spoken: "7 days", ms: 7 * DAY, bucket: "day", bucketMs: DAY },
  { id: "month", label: "30d", spoken: "30 days", ms: 30 * DAY, bucket: "day", bucketMs: DAY },
  {
    id: "quarter",
    label: "90d",
    spoken: "90 days",
    ms: 90 * DAY,
    bucket: "week",
    bucketMs: 7 * DAY,
  },
];

export type PeriodId = Period["id"];

export function periodOf(id: PeriodId): Period {
  return PERIODS.find((period) => period.id === id) ?? PERIODS[1]!;
}

export type MetricsTab = "usage" | "costs" | "models" | "health";

export const TABS: readonly { value: MetricsTab; label: string }[] = [
  { value: "usage", label: "Usage" },
  { value: "costs", label: "Costs" },
  { value: "models", label: "Models" },
  { value: "health", label: "Health" },
];

/** Machines are not a breakdown: the fleet ribbon splits every page by machine. */
export const DIMENSIONS: readonly {
  value: Extract<Dimension, "project" | "model" | "account" | "provider">;
  label: string;
}[] = [
  { value: "project", label: "Projects" },
  { value: "model", label: "Models" },
  { value: "account", label: "Accounts" },
  { value: "provider", label: "Providers" },
];

export type BreakdownDimension = (typeof DIMENSIONS)[number]["value"];

/**
 * The ledger ranks by requests and permits up to 10,000 groups. Fetch once so
 * cost sorting and zero-cost, high-volume usage do not compete for a few slots.
 */
export const BREAKDOWN_LIMIT = 10_000;
/** Recent requests shown per page (desktop `usage.requests` limit). */
export const RECENT_LIMIT = 30;

/** A machine picked on the fleet ribbon: its usage key (server id) and label. */
export interface MachineFocus {
  readonly key: string;
  readonly label: string;
}

export function usageQuery(period: Period, now: number, focus: MachineFocus | null): UsageQuery {
  const machines: UsageMachines = focus
    ? { scope: "only", machines: [focus.key] }
    : { scope: "fleet" };
  return { from_ms: now - period.ms, to_ms: now, machines };
}

/** Hourly periods widened to daily detail by retention chart daily buckets. */
export function chartBucketMs(period: Period, resolution: string | null | undefined): number {
  return period.bucket === "hour" && resolution === "day" ? DAY : period.bucketMs;
}

/** One answered selection; also the offline snapshot key. */
export function selectionKey(
  period: PeriodId,
  focus: MachineFocus | null,
  dimension: BreakdownDimension,
): string {
  return `usage:${period}:${focus?.key ?? "fleet"}:${dimension}`;
}
