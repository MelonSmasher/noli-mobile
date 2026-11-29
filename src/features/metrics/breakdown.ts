import type { Money, Tok, UsageRow, UsageTotals } from "@melonsmasher/noli-contracts";
import { knownMoney, totalTokens, usdOf } from "@melonsmasher/noli-presentation/metrics";

/** Rows shown before "Show all". */
export const TOP_ROWS = 8;

/** Usage ranks by requests, then attempts, then name (desktop `usageRows`). */
export function usageOrder<T extends UsageRow>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      b.totals.requests - a.totals.requests ||
      b.totals.attempts - a.totals.attempts ||
      a.label.localeCompare(b.label),
  );
}

/** Costs rank by API charges, then plan usage, then requests, then name (desktop `costRows`). */
export function costOrder<T extends UsageRow>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      usdOf(b.totals.api_charges_usd) - usdOf(a.totals.api_charges_usd) ||
      usdOf(b.totals.subscription_value_usd) - usdOf(a.totals.subscription_value_usd) ||
      b.totals.requests - a.totals.requests ||
      a.label.localeCompare(b.label),
  );
}

/** How a bar draws an amount: hatched when unavailable, dashed fill when approximate. */
export interface BarState {
  /** 0..1 of the largest row. */
  readonly fraction: number;
  readonly unavailable: boolean;
  readonly approximate: boolean;
}

const isApproximate = (value: Money | Tok) =>
  value.completeness !== "complete" || value.quality === "partial" || value.quality === "estimated";

export function moneyBar(value: Money, max: number): BarState {
  return {
    fraction: max > 0 ? usdOf(value) / max : 0,
    unavailable: !knownMoney(value),
    approximate: isApproximate(value),
  };
}

export function tokenBar(totals: UsageTotals, max: number): BarState {
  const token = totalTokens(totals);
  const unavailable = token.quality === "unknown" || token.value == null;
  return {
    fraction: unavailable || max <= 0 ? 0 : (token.value ?? 0) / max,
    unavailable,
    approximate: isApproximate(token),
  };
}

export function tokenMax(rows: readonly UsageRow[]): number {
  return Math.max(1, ...rows.map((row) => totalTokens(row.totals).value ?? 0));
}

/** Both cost bars share one dollar scale. */
export function costMax(rows: readonly UsageRow[]): number {
  return Math.max(
    0.0001,
    ...rows.flatMap((row) => [
      usdOf(row.totals.api_charges_usd),
      usdOf(row.totals.subscription_value_usd),
    ]),
  );
}

export interface CompositionPart {
  readonly key: "input" | "output" | "cache-read" | "cache-write";
  readonly label: string;
  readonly value: Tok;
  /** The known amount, or null when unavailable. */
  readonly known: number | null;
  /** Share of the known total, or null when the split is not meaningful. */
  readonly share: number | null;
  readonly approximate: boolean;
}

/**
 * Where the tokens went (desktop `TokenComposition.svelte`). Shares are of
 * known tokens and only shown when more than one kind has any.
 */
export function tokenComposition(totals: UsageTotals): {
  parts: CompositionPart[];
  meaningful: boolean;
  complete: boolean;
} {
  const raw = [
    { key: "input", label: "Input", value: totals.input },
    { key: "output", label: "Output", value: totals.output },
    { key: "cache-read", label: "Cache read", value: totals.cache_read },
    { key: "cache-write", label: "Cache write", value: totals.cache_write },
  ] as const;
  const knownOf = (value: Tok) =>
    value.quality !== "unknown" && value.value != null ? value.value : null;
  const knownTotal = raw.reduce((sum, part) => sum + (knownOf(part.value) ?? 0), 0);
  const meaningful = raw.filter((part) => (knownOf(part.value) ?? 0) > 0).length > 1;
  return {
    parts: raw.map((part) => {
      const known = knownOf(part.value);
      return {
        ...part,
        known,
        share: meaningful && known != null ? known / knownTotal : null,
        approximate: part.value.completeness !== "complete" || part.value.quality !== "reported",
      };
    }),
    meaningful,
    complete: raw.every(
      (part) =>
        part.value.completeness === "complete" &&
        part.value.quality === "reported" &&
        knownOf(part.value) != null,
    ),
  };
}
