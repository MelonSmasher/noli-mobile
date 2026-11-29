import type {
  Project,
  Tok,
  UsageProject,
  UsageRow,
  UsageTotals,
} from "@melonsmasher/noli-contracts";
import { addMoney } from "@melonsmasher/noli-presentation/metrics";

import { projectGroupKey } from "../inbox/model/inbox";

/** One machine's checkout of a project, as the ledger's project rows name it. */
export interface UsageCheckout {
  machineId: string;
  serverId: string;
  machineLabel: string;
  project: Project;
}

/** Display-only checkout metadata; the persisted ledger rows stay unchanged. */
export interface ProjectUsageRow extends UsageRow {
  readonly checkout?: UsageCheckout;
  readonly metadata?: UsageProject;
}

interface CheckoutGroup {
  readonly key: string;
  readonly name: string;
  readonly detail: string;
  readonly checkout?: UsageCheckout;
  metadata?: UsageProject;
}

/** Only machine-local project keys can be resolved by the bounded metadata API. */
export function isProjectUsageKey(key: string): boolean {
  if (key.length > 1024) return false;
  try {
    const value: unknown = JSON.parse(key);
    return (
      Array.isArray(value) &&
      value.length === 2 &&
      value.every((part) => typeof part === "string" && part.length > 0 && part.length <= 256)
    );
  } catch {
    return false;
  }
}

function combineCompleteness(parts: readonly Tok[]): Tok["completeness"] {
  if (
    !parts.length ||
    parts.some((part) => part.completeness !== "complete" && part.completeness !== "partial")
  ) {
    return "unknown";
  }
  return parts.some((part) => part.completeness === "partial") ? "partial" : "complete";
}

/** Desktop `addTokens`: sum counters without promoting estimated partial evidence to a whole total. */
function addTokens(...parts: Tok[]): Tok {
  const known = parts.filter((part) => part.value != null && part.quality !== "unknown");
  if (!known.length)
    return { value: null, quality: "unknown", completeness: combineCompleteness(parts) };
  const quality: Tok["quality"] =
    known.length < parts.length || known.some((part) => part.quality === "partial")
      ? "partial"
      : known.some((part) => part.quality === "estimated")
        ? "estimated"
        : "reported";
  return {
    value: known.reduce((sum, part) => sum + (part.value ?? 0), 0),
    quality,
    completeness: combineCompleteness(parts),
  };
}

/**
 * Desktop `addTotals`: combines breakdown rows' totals as the ledger merges them.
 * Medians don't add, so a sum of more than one row has no first-token or latency median.
 */
function addTotals(totals: readonly [UsageTotals, ...UsageTotals[]]): UsageTotals {
  if (totals.length === 1) return totals[0];
  const intervals = totals.flatMap((value) => (value.interval ? [value.interval] : []));
  const sum = (pick: (value: UsageTotals) => number) =>
    totals.reduce((total, value) => total + pick(value), 0);
  return {
    interval: intervals.length
      ? {
          resolution: intervals.some((interval) => interval.resolution === "day") ? "day" : "hour",
          start_ms: Math.min(...intervals.map((interval) => interval.start_ms)),
          end_ms: Math.max(...intervals.map((interval) => interval.end_ms)),
        }
      : null,
    requests: sum((value) => value.requests),
    attempts: sum((value) => value.attempts),
    failures: sum((value) => value.failures),
    input: addTokens(...totals.map((value) => value.input)),
    output: addTokens(...totals.map((value) => value.output)),
    cache_read: addTokens(...totals.map((value) => value.cache_read)),
    cache_write: addTokens(...totals.map((value) => value.cache_write)),
    reasoning: addTokens(...totals.map((value) => value.reasoning)),
    api_charges_usd: addMoney(...totals.map((value) => value.api_charges_usd)),
    subscription_value_usd: addMoney(...totals.map((value) => value.subscription_value_usd)),
    ttft_p50_ms: null,
    latency_p50_ms: null,
  };
}

/**
 * Group ledger rows by canonical repository identity, retaining only the supplied totals.
 * Server metadata resolves historical usage from origins the phone is not paired with;
 * paired checkouts supply cached icons and the inbox's stable forge identity when available.
 * Unknown/unassigned rows pass through, and no-remote projects remain origin-local.
 */
export function collapseProjectRows(
  rows: readonly UsageRow[],
  checkouts: readonly UsageCheckout[],
  projects: readonly UsageProject[] = [],
): ProjectUsageRow[] {
  const groups = new Map<string, CheckoutGroup>();
  const groupOf = new Map<string, CheckoutGroup>();
  const repositoryGroups = new Map<string, string>();
  const metadataOf = new Map(projects.map((project) => [project.key, project]));
  for (const checkout of checkouts) {
    const key = projectGroupKey(checkout.machineId, checkout.project);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        name: checkout.project.name,
        detail: checkout.project.repository?.key || checkout.machineLabel,
        checkout,
      };
      groups.set(key, group);
    }
    if (checkout.project.repository?.key)
      repositoryGroups.set(checkout.project.repository.key, key);
    groupOf.set(JSON.stringify([checkout.serverId, checkout.project.id]), group);
  }

  const slots: (UsageRow | string)[] = [];
  const totalsOf = new Map<string, [UsageTotals, ...UsageTotals[]]>();
  for (const row of rows) {
    let group = groupOf.get(row.key);
    const metadata = metadataOf.get(row.key);
    if (metadata) {
      const key = metadata.repository_key
        ? (repositoryGroups.get(metadata.repository_key) ?? `repository:${metadata.repository_key}`)
        : group?.checkout && !group.checkout.project.repository
          ? group.key
          : `checkout:${row.key}`;
      group = groups.get(key);
      if (!group) {
        group = {
          key,
          name: metadata.name,
          detail: metadata.repository_key || row.label,
          metadata,
        };
        groups.set(key, group);
      } else if (!group.metadata || (!group.metadata.icon && metadata.icon)) {
        group.metadata = metadata;
      }
    }
    if (!group) {
      slots.push(row);
      continue;
    }
    const totals = totalsOf.get(group.key);
    if (totals) totals.push(row.totals);
    else {
      totalsOf.set(group.key, [row.totals]);
      slots.push(group.key);
    }
  }

  const namesUsed = new Map<string, number>();
  for (const key of totalsOf.keys()) {
    const name = groups.get(key)!.name;
    namesUsed.set(name, (namesUsed.get(name) ?? 0) + 1);
  }

  return slots.map((slot) => {
    if (typeof slot !== "string") return slot;
    const group = groups.get(slot)!;
    return {
      key: slot,
      checkout: group.checkout,
      metadata: group.metadata,
      label: namesUsed.get(group.name)! > 1 ? `${group.name} · ${group.detail}` : group.name,
      totals: addTotals(totalsOf.get(slot)!),
    };
  });
}
