import type { Money, PlanSavings, UsageTotals } from "@melonsmasher/noli-contracts";
import { addMoney, money } from "@melonsmasher/noli-presentation/metrics";

import { knownUsd, multiplier } from "./format";
import type { MachineFocus } from "./periods";

export interface CostFigures {
  /** The headline: API charges plus plan usage at API prices, as one amount. */
  readonly total: Money;
  readonly api: Money;
  /** Plan usage at API prices (the API-equivalent estimate). */
  readonly plan: Money;
  /** Configured plan cost prorated over the interval, or "—". */
  readonly planCost: string | null;
  /** Plan value multiplier, or "—". */
  readonly multiplier: string | null;
  /** Names the plans that need a Monthly plan cost before cost/multiplier exist. */
  readonly missingPrice: string | null;
}

/**
 * Costs figures (desktop Costs hero). Prices are set on desktop
 * only (they are Admin); the phone names which plans need one. Missing or zero prices
 * leave the plan cost and multiplier unavailable.
 */
export function costFigures(
  totals: UsageTotals,
  savings: PlanSavings | null,
  focus: MachineFocus | null,
): CostFigures {
  const plans = savings && savings.accounts > 0 ? savings : null;
  const plan = plans ? plans.api_equivalent_usd : totals.subscription_value_usd;
  const missing = savings?.missing_price_accounts ?? [];
  const where = savings?.uses_fleet_prices ? " → All machines" : focus ? ` → ${focus.label}` : "";
  return {
    total: addMoney(totals.api_charges_usd, plan),
    api: totals.api_charges_usd,
    plan,
    planCost: plans
      ? plans.configured_plan_cost_usd == null || plans.configured_plan_cost_usd === 0
        ? "—"
        : money(knownUsd(plans.configured_plan_cost_usd))
      : null,
    multiplier: plans ? multiplier(plans.value_ratio) : null,
    missingPrice: missing.length
      ? `Set Monthly plan cost (USD) for ${missing.join(", ")} on desktop in Settings → Models & accounts${where}.`
      : null,
  };
}
