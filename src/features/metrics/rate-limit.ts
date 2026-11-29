import type {
  AccountKind,
  ProviderKind,
  QuotaWindowView,
  RateLimitView,
} from "@melonsmasher/noli-contracts";

import { quotaInvalidReason, type QuotaInvalidReason } from "./quota";

/**
 * Claude subscription quota comes from `anthropic-ratelimit-unified-*`
 * response headers (shared by every machine): the 5-hour, weekly,
 * weekly-with-overage and extra-usage windows plus the unified status. Native
 * Claude Code sends no background usage request; Noli's opt-in background
 * usage polling refreshes the 5-hour and weekly windows only, so per-model
 * weekly rows and extra-usage amounts are not shown (desktop `rate-limit.ts`).
 */
export function claudeSubscription(
  provider: ProviderKind | undefined,
  kind: AccountKind | undefined,
): boolean {
  return provider === "anthropic" && kind === "subscription";
}

/** Display labels of the four header windows (`5h`, `7d`, `7d_oi`, `overage`). */
const HEADER_WINDOWS: Record<string, true> = {
  "5-hour": true,
  Weekly: true,
  "Weekly · Overage included": true,
  "Extra usage": true,
};

/** The windows a Claude subscription reports through its headers. */
export function claudeWindows(windows: QuotaWindowView[]): QuotaWindowView[] {
  return windows.filter((window) => HEADER_WINDOWS[window.label] === true);
}

const WINDOW_LABELS: Record<string, string> = {
  "5h": "5-hour",
  five_hour: "5-hour",
  "7d": "Weekly",
  seven_day: "Weekly",
  "7d_oi": "Weekly · Overage included",
  seven_day_oi: "Weekly · Overage included",
  overage: "Extra usage",
};

/** A provider window key or claim, readable; unknown values stay as reported. */
export function windowLabel(value: string): string {
  return WINDOW_LABELS[value] ?? value.replaceAll("_", " ");
}

const STATUS_LABELS: Record<string, string> = {
  allowed: "Within limits",
  allowed_warning: "Approaching limit",
  rejected: "Limit reached",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status.replaceAll("_", " ");
}

const PERCENT = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
export function percentLabel(value: number): string {
  return `${PERCENT.format(value)}%`;
}

export interface RateLimitSummary {
  /** Why the snapshot is not current; `null` when it is. */
  invalid: QuotaInvalidReason | null;
  /** Unified status, prefixed as last reported when not current. */
  status: string | null;
  /** The binding window (`representative-claim`). */
  claim: string | null;
  overage: string | null;
  details: string[];
}

/** Everything the headers reported, never presenting a stale snapshot as current. */
export function rateLimitSummary(view: RateLimitView, now: number): RateLimitSummary {
  const invalid = quotaInvalidReason(view, now);
  const prefix = invalid ? "Last reported · " : "";
  const status = view.status ? `${prefix}${statusLabel(view.status)}` : null;
  const claim = view.representative_claim
    ? `Binding limit · ${windowLabel(view.representative_claim)}`
    : null;
  let overage: string | null = null;
  if (view.overage_status) {
    overage = `${prefix}Extra usage · ${statusLabel(view.overage_status)}`;
    if (view.overage_disabled_reason) {
      overage += ` (${view.overage_disabled_reason.replaceAll("_", " ")})`;
    }
  } else if (view.overage_in_use) {
    overage = `${prefix}Extra usage · in use`;
  }
  const details: string[] = [];
  for (const threshold of view.thresholds ?? []) {
    details.push(
      `${windowLabel(threshold.window)} warning threshold passed at ${percentLabel(threshold.surpassed_percent)}`,
    );
  }
  if (view.overage_period_monthly_percent != null) {
    details.push(`Extra usage this month · ${percentLabel(view.overage_period_monthly_percent)}`);
  }
  if (view.overage_period_channel_percent != null) {
    details.push(`Extra usage this channel · ${percentLabel(view.overage_period_channel_percent)}`);
  }
  if (view.grace_5h_percent != null) {
    details.push(`5-hour grace · ${percentLabel(view.grace_5h_percent)}`);
  }
  if (view.grace_7d_percent != null) {
    details.push(`Weekly grace · ${percentLabel(view.grace_7d_percent)}`);
  }
  if (view.fallback_available) details.push("Fallback model available");
  if (view.upgrade_paths?.length) {
    details.push(
      `Upgrade · ${view.upgrade_paths.map((path) => path.replaceAll("_", " ")).join(", ")}`,
    );
  }
  return { invalid, status, claim, overage, details };
}

/**
 * The provider last reported this Claude account at its usage limit, with no
 * reported reset passed yet. A blocked account receives no traffic, so an
 * old report still counts: "Check now" lets the next request recheck it.
 */
export function usageLimited(rateLimit: RateLimitView | null | undefined, now: number): boolean {
  return (
    rateLimit?.status === "rejected" && (rateLimit.resets_ms == null || rateLimit.resets_ms > now)
  );
}
