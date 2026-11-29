import type { Money, Tok } from "@melonsmasher/noli-contracts";

import { ClientError } from "../../../modules/noli-runtime";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const SHORT_DATE = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const DAY_HOUR = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric" });
const MULTIPLIER = new Intl.NumberFormat("en", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const COUNT = new Intl.NumberFormat("en");

/** Desktop `relativeTime`: a compact age ("now", "5m", "3h", "2d", "4w", then a date). */
export function relativeAge(ms: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - ms) / 1000);
  if (seconds < 45) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return SHORT_DATE.format(ms);
}

/** "just now", "5m ago", or "on Oct 1" once the compact age becomes a date. */
export function agoText(ms: number, now: number): string {
  const age = relativeAge(ms, now);
  if (age === "now") return "just now";
  return /^\d+[mhdw]$/.test(age) ? `${age} ago` : `on ${age}`;
}
/** "Last known · 5 min ago": cached figures are dated, never presented as current. */
export function lastKnown(savedMs: number, now: number): string {
  const age = Math.max(0, now - savedMs);
  if (age < MINUTE) return "Last known · just now";
  if (age < HOUR) return `Last known · ${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `Last known · ${Math.floor(age / HOUR)} h ago`;
  return `Last known · ${SHORT_DATE.format(savedMs)}`;
}

/** Median latencies in seconds; missing stays missing. */
export function latency(ms: number | null | undefined): string {
  return ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`;
}

export function count(value: number): string {
  return COUNT.format(value);
}

/** A complete, reported amount (desktop formats fleet sums this way). */
export function knownUsd(usd: number): Money {
  return { usd, quality: "reported", completeness: "complete" };
}

export function knownTokens(value: number): Tok {
  return { value, quality: "reported", completeness: "complete" };
}

/** Bucket labels: hours inside a day, days beyond. */
export function bucketLabel(ms: number, bucketMs: number): string {
  return (bucketMs < DAY ? DAY_HOUR : SHORT_DATE).format(ms);
}

/** "Oct 11 to Oct 18, daily detail" for the answered interval. */
export function rangeLabel(
  interval: { start_ms: number; end_ms: number; resolution: string } | null | undefined,
): string {
  if (!interval) return "";
  const range = `${SHORT_DATE.format(interval.start_ms)} to ${SHORT_DATE.format(interval.end_ms)}`;
  return interval.resolution === "day" ? `${range}, daily detail` : range;
}

/** Plan value multiplier: one decimal, or missing. */
export function multiplier(ratio: number | null | undefined): string {
  return ratio == null ? "—" : `${MULTIPLIER.format(ratio)}×`;
}

/**
 * Anthropic's current consumer names (Oct 30 2026: Free, Pro, Max, Ultra) for a
 * reported tier: Max 5x is Max and Max 20x is Ultra. Display only; the reported
 * string is kept, and the name never implies which usage windows apply.
 */
function claudePlanName(tier: string): string | null {
  if (/ultra/i.test(tier) || /(?:^|_)max_20x$/i.test(tier)) return "Ultra";
  if (/^(?:(?:default_)?claude_)?max(?:_5x)?$/i.test(tier)) return "Max";
  return null;
}

/**
 * Presentation only: preserve the reported tier, never infer one from the
 * account (desktop `accountPlanLabel`).
 */
export function accountPlanLabel(plan: string | null | undefined, kind?: string): string {
  const reported = plan?.trim();
  if (!reported || reported === "default_claude_ai") {
    return kind === "subscription" ? "Subscription · tier not reported" : "Tier not reported";
  }
  const organization = /^(Team|Enterprise) · /.test(reported);
  return reported
    .split(" · ")
    .map((part) => {
      const claudeTier = /^default_claude_(free|pro|team|enterprise|max(?:_\d+x)?)$/i.exec(
        part,
      )?.[1];
      const renamed = claudePlanName(part);
      // Inside a Team/Enterprise label the rate-limit tier is a usage tier, not a consumer plan.
      if (
        organization &&
        /^default_claude_/i.test(part) &&
        (renamed || /^max_\d+x$/i.test(claudeTier ?? ""))
      ) {
        return `${renamed ?? claudeTier!.slice("max_".length)} usage tier`;
      }
      if (renamed) return renamed;
      const seat = /^team_tier_(\d+)$/i.exec(part);
      if (seat) return `Seat tier ${seat[1]}`;
      const tier = claudeTier ?? part;
      return tier
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .split(" ")
        .map((word) => {
          if (word.toLowerCase() === "api") return "API";
          if (/^\d+x$/i.test(word)) return word.toLowerCase();
          const normalized = word === word.toUpperCase() ? word.toLowerCase() : word;
          return normalized.charAt(0).toUpperCase() + normalized.slice(1);
        })
        .join(" ");
    })
    .join(" · ");
}

/** Error text for a failed read; never a raw provider report. */
export function errorText(error: unknown): string {
  if (error instanceof ClientError && error.error.message) return error.error.message;
  return error instanceof Error ? error.message : String(error);
}
