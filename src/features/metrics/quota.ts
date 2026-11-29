import type {
  AccountQuotaView,
  CreditBalanceView,
  QuotaStaleReason,
  QuotaWindowView,
} from "@melonsmasher/noli-contracts";
import { resetsIn } from "@melonsmasher/noli-presentation/metrics";

import { agoText } from "./format";

const MINUTE = 60_000;
/** Snapshots older than this are stale between provider updates. */
const OBSERVATION_TTL = 15 * MINUTE;

export type QuotaInvalidReason = QuotaStaleReason | "unavailable";
/** A provider-reported snapshot: a quota window or Claude's rate-limit state. */
export type QuotaObservation = Pick<
  QuotaWindowView,
  "observed_ms" | "resets_ms" | "stale" | "stale_reason"
>;

/**
 * Keeps the server's invalidation and ages snapshots between provider updates
 * (desktop `quota-validity.ts`). Clock skew and old reports take precedence
 * over an elapsed reset.
 */
export function quotaInvalidReason(
  window: QuotaObservation,
  now: number,
): QuotaInvalidReason | null {
  if (window.stale_reason === "observation_future" || window.observed_ms > now + MINUTE) {
    return "observation_future";
  }
  if (window.stale_reason === "observation_old" || now - window.observed_ms > OBSERVATION_TTL) {
    return "observation_old";
  }
  // A reset at or before the report has elapsed even if this clock was read
  // shortly before the report arrived.
  if (
    window.stale_reason === "reset_elapsed" ||
    (window.resets_ms != null && window.resets_ms <= Math.max(now, window.observed_ms))
  ) {
    return "reset_elapsed";
  }
  return window.stale ? "unavailable" : null;
}

/** Burn and depletion under desktop's segment rules. */
export function quotaEstimate(
  window: QuotaWindowView,
  reason: QuotaInvalidReason | null,
  now: number,
): string {
  if (reason === "reset_elapsed") return "Estimate unavailable · awaiting reset update";
  if (reason === "observation_old") return "Estimate unavailable · observation older than 15m";
  if (reason === "observation_future") return "Estimate unavailable · observation clock mismatch";
  if (reason) return "Estimate unavailable · provider observation unavailable";
  const used = window.used_percent;
  if (used != null && used >= 100) return "Exhausted";
  if (used == null) return "Estimate unavailable · usage not reported";
  const rate = window.burn_rate_percent_per_hour;
  if (rate == null) return "Estimate unavailable · insufficient history";
  if (rate === 0) return "No measurable burn";
  const depletion = window.depletion_ms;
  // A null prediction can mean reset first or an elapsed estimate; only the
  // measured rate classifies that boundary. The ETA itself always comes from the gateway.
  const reset = window.resets_ms;
  if (
    reset != null &&
    (depletion != null
      ? depletion >= reset
      : window.observed_ms + ((100 - used) / rate) * 3_600_000 >= reset - 1)
  ) {
    return "Resets before estimated depletion";
  }
  if (depletion == null) return "Estimate unavailable · awaiting usage update";
  if (depletion <= now) return "Estimated depletion time passed · awaiting update";
  return resetsIn(depletion, now).replace("Resets", "Estimated depletion");
}

export function quotaReset(
  window: QuotaWindowView,
  reason: QuotaInvalidReason | null,
  now: number,
): string {
  if (window.resets_ms == null) return "Reset not reported";
  if (reason === "observation_future") return "Reset timing unavailable · clock mismatch";
  if (reason === "reset_elapsed" || window.resets_ms <= Math.max(now, window.observed_ms)) {
    return "Reported reset time passed";
  }
  return `Provider reset · ${resetsIn(window.resets_ms, now)}`;
}

/** When the provider last reported, prefixed with why a stale card is stale. */
export function quotaFreshness(
  window: QuotaWindowView,
  reason: QuotaInvalidReason | null,
  now: number,
): string {
  const prefix =
    reason === "reset_elapsed"
      ? "Awaiting reset update · "
      : reason === "observation_old"
        ? "Stale observation · "
        : reason === "unavailable"
          ? "Observation unavailable · "
          : "";
  let when: string;
  if (window.observed_ms <= 0) when = "Observation time not reported";
  else if (reason === "observation_future") when = "Observation time is in the future";
  else if (reason === "observation_old" && now - window.observed_ms <= OBSERVATION_TTL) {
    when = "Observation age differs between machine clocks";
  } else if (now - window.observed_ms < MINUTE) when = "Reported just now";
  else when = `Reported ${agoText(window.observed_ms, now)}`;
  return prefix + when;
}

/** Usage bar fill (0..100); unknown usage draws an empty, hatched track. */
export function quotaFill(window: QuotaWindowView): number {
  return Math.max(0, Math.min(100, window.used_percent ?? 0));
}

/** Identity without the plan: a plan string can change on the same account. */
const compositeKey = (account: AccountQuotaView) =>
  [account.provider ?? "", account.provider_label, account.account_label, account.kind ?? ""].join(
    "\u0000",
  );

const idKey = (account: AccountQuotaView, id: string) =>
  `id\u0000${account.provider ?? ""}\u0000${id}`;

/** Newest provider evidence in a whole snapshot: its windows and rate-limit state. */
function freshness(account: AccountQuotaView): number {
  let newest = Number.NEGATIVE_INFINITY;
  for (const window of account.windows) newest = Math.max(newest, window.observed_ms);
  if (account.rate_limit) newest = Math.max(newest, account.rate_limit.observed_ms);
  return newest;
}

/** Break equal-newest ties without retaining an older window from a legacy machine. */
function oldestObservation(account: AccountQuotaView): number {
  let oldest = Number.POSITIVE_INFINITY;
  for (const window of account.windows) oldest = Math.min(oldest, window.observed_ms);
  if (account.rate_limit) oldest = Math.min(oldest, account.rate_limit.observed_ms);
  return oldest;
}

function mergeWindows(seen: AccountQuotaView, account: AccountQuotaView): AccountQuotaView {
  const windows = new Map(seen.windows.map((window) => [window.label, window]));
  for (const window of account.windows) {
    const kept = windows.get(window.label);
    if (!kept || window.observed_ms > kept.observed_ms) windows.set(window.label, window);
  }
  const credits = new Map((seen.credits ?? []).map((credit) => [credit.label, credit]));
  for (const credit of account.credits ?? []) {
    const kept = credits.get(credit.label);
    if (!kept || credit.observed_ms > kept.observed_ms) credits.set(credit.label, credit);
  }
  return { ...seen, windows: [...windows.values()], credits: [...credits.values()] };
}

/**
 * One card per account. An account reported more than once (one per machine
 * that holds it) is counted once, identified by its stable `account_id`, else
 * by provider, labels and kind (never the plan, which can change). A report
 * without an id joins the one id known for its labels; when several ids share
 * those labels it stays separate rather than guess. Distinct ids never merge.
 *
 * A Claude subscription shows one whole snapshot, the one with the newest
 * window or rate-limit observation. Ties prefer the newer oldest observation,
 * then the first report, so a shared fresh reading does not preserve older
 * leftover windows. Windows, rate-limit state and credits from competing snapshots
 * are never mixed. Other providers keep each window's and credit's newest
 * observation. Windows are never summed.
 */
export function distinctAccounts(accounts: readonly AccountQuotaView[]): AccountQuotaView[] {
  const idsByComposite = new Map<string, Set<string>>();
  for (const account of accounts) {
    if (!account.account_id) continue;
    const composite = compositeKey(account);
    const ids = idsByComposite.get(composite) ?? new Set<string>();
    ids.add(idKey(account, account.account_id));
    idsByComposite.set(composite, ids);
  }
  const keyOf = (account: AccountQuotaView) => {
    if (account.account_id) return idKey(account, account.account_id);
    const composite = compositeKey(account);
    const ids = idsByComposite.get(composite);
    return ids?.size === 1 ? [...ids][0]! : `legacy\u0000${composite}`;
  };

  const merged = new Map<string, AccountQuotaView>();
  for (const account of accounts) {
    const key = keyOf(account);
    const seen = merged.get(key);
    if (!seen) merged.set(key, account);
    // Identity keys include the provider, so both reports share it.
    else if (
      seen.provider === "anthropic" &&
      seen.kind === "subscription" &&
      account.kind === "subscription"
    ) {
      const newest = freshness(account);
      const seenNewest = freshness(seen);
      if (
        newest > seenNewest ||
        (newest === seenNewest && oldestObservation(account) > oldestObservation(seen))
      ) {
        merged.set(key, account);
      }
    } else merged.set(key, mergeWindows(seen, account));
  }
  return [...merged.values()];
}

/** Credits a provider actually reported; empty means not supported or not reported, never zero. */
export function reportedCredits(
  credits: readonly CreditBalanceView[] | undefined,
): CreditBalanceView[] {
  return (credits ?? []).filter(
    (credit) =>
      credit.balance != null ||
      credit.used != null ||
      credit.limit != null ||
      credit.enabled != null ||
      credit.unlimited === true,
  );
}

const CREDIT_NUMBER = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });

export function creditAmount(value: number, unit: string): string {
  return `${CREDIT_NUMBER.format(value)}${unit ? ` ${unit}` : ""}`;
}

export function creditFreshness(credit: CreditBalanceView, now: number): string {
  const state = credit.stale ? "Stale · last reported" : "Reported";
  if (credit.observed_ms <= 0) return `${state} · time not reported`;
  return now - credit.observed_ms < 45_000
    ? `${state} just now`
    : `${state} ${agoText(credit.observed_ms, now)}`;
}
