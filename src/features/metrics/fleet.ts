import type { Money, UsageRow } from "@melonsmasher/noli-contracts";
import {
  money,
  partialCostNote,
  tokens,
  totalTokens,
  usdOf,
} from "@melonsmasher/noli-presentation/metrics";

import { mix, requireColor, toHex } from "../../ui/theme/color";
import type { MobileColors } from "../../ui/theme";
import { count } from "./format";

export type RibbonMeasure = "tokens" | "requests" | "api" | "plan";

export interface RibbonSegment {
  /** The machine's usage key (server id). */
  readonly key: string;
  readonly label: string;
  /** Null when the amount is unavailable; it never takes a share. */
  readonly value: number | null;
  readonly text: string;
  /** The shared partial-cost wording when the amount leaves costs out. */
  readonly note: string | null;
  readonly color: string;
}

export interface FleetTotals {
  readonly tokens: number;
  readonly requests: number;
  readonly api: number;
  readonly plan: number;
}

/**
 * Machines with consumption, most tokens first (desktop `fleetOrder`). Rows
 * are keyed by server id; equal labels never merge machines.
 */
export function fleetOrder(rows: readonly UsageRow[]): UsageRow[] {
  return rows
    .filter((row) => row.totals.requests > 0 || row.totals.attempts > 0)
    .sort(
      (a, b) =>
        (totalTokens(b.totals).value ?? 0) - (totalTokens(a.totals).value ?? 0) ||
        b.totals.requests - a.totals.requests ||
        a.label.localeCompare(b.label),
    );
}

export function fleetTotals(order: readonly UsageRow[]): FleetTotals {
  return order.reduce<FleetTotals>(
    (sum, row) => ({
      tokens: sum.tokens + (totalTokens(row.totals).value ?? 0),
      requests: sum.requests + row.totals.requests,
      api: sum.api + usdOf(row.totals.api_charges_usd),
      plan: sum.plan + usdOf(row.totals.subscription_value_usd),
    }),
    { tokens: 0, requests: 0, api: 0, plan: 0 },
  );
}

/**
 * Theme colours by position, so series identity follows the light or dark
 * theme; past six, the hues repeat softened toward the text colour.
 */
export function seriesColors(keys: readonly string[], colors: MobileColors): Map<string, string> {
  const base = [colors.accent, colors.info, colors.merged, colors.ok, colors.warn, colors.bad];
  const text = requireColor(colors.text, "text");
  return new Map(
    keys.map((key, index) => {
      const hue = base[index % base.length]!;
      return [key, index < base.length ? hue : toHex(mix(requireColor(hue, "series"), text, 0.45))];
    }),
  );
}

/** Machine colours by fleet position (desktop MACHINE_COLORS). */
export function machineColors(
  order: readonly UsageRow[],
  colors: MobileColors,
): Map<string, string> {
  return seriesColors(
    order.map((row) => row.key),
    colors,
  );
}

const knownAmount = (value: Money) =>
  value.quality === "unknown" || value.usd == null ? null : value.usd;

export function ribbonSegments(
  order: readonly UsageRow[],
  measure: RibbonMeasure,
  colorOf: ReadonlyMap<string, string>,
): RibbonSegment[] {
  return order.map((row) => {
    const token = totalTokens(row.totals);
    const api = row.totals.api_charges_usd;
    const plan = row.totals.subscription_value_usd;
    const [value, text, note] =
      measure === "tokens"
        ? [token.quality === "unknown" ? null : (token.value ?? null), tokens(token), null]
        : measure === "requests"
          ? [row.totals.requests, count(row.totals.requests), null]
          : measure === "api"
            ? [knownAmount(api), money(api), partialCostNote(api)]
            : [knownAmount(plan), money(plan), partialCostNote(plan)];
    return { key: row.key, label: row.label, value, text, note, color: colorOf.get(row.key)! };
  });
}

export interface RibbonShare {
  readonly segment: RibbonSegment;
  /** 0..1 of the known total. */
  readonly share: number;
}

/** Positive, known segments and their share; unknown amounts take no width. */
export function ribbonShares(segments: readonly RibbonSegment[]): {
  shares: RibbonShare[];
  unknown: number;
} {
  const known = segments.filter((segment) => segment.value != null && segment.value > 0);
  const sum = known.reduce((total, segment) => total + segment.value!, 0);
  return {
    shares: known.map((segment) => ({ segment, share: segment.value! / sum })),
    unknown: segments.filter((segment) => segment.value == null).length,
  };
}
