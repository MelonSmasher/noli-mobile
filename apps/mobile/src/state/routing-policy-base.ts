import type { RoutingPolicy } from "@noli/contracts";

/** This process's last write to a machine, and the policy the machine showed when it was made. */
export interface LastRoutingWrite {
  readonly written: RoutingPolicy;
  readonly over: string;
}

export const routingPolicyKey = (policy: RoutingPolicy): string => JSON.stringify(policy);

/**
 * What a write changes: the last write while the machine still shows what it was made over (the
 * machine has not caught up), else what the machine shows, which then holds that write or a newer one.
 */
export function routingPolicyBase(
  shown: RoutingPolicy,
  last: LastRoutingWrite | undefined,
): RoutingPolicy {
  return last !== undefined && last.over === routingPolicyKey(shown) ? last.written : shown;
}
