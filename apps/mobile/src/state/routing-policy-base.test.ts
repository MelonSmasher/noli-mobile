import { RoutingPolicy } from "@noli/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { routingPolicyBase, routingPolicyKey } from "./routing-policy-base";

const policy = Schema.decodeSync(RoutingPolicy)({});

describe("routing policy writes", () => {
  it("change the machine's policy, or this process's last write until the machine catches up", () => {
    const fallbackOn = { ...policy, apiKeyFallback: !policy.apiKeyFallback };
    const last = { written: fallbackOn, over: routingPolicyKey(policy) };
    // Nothing written yet: the machine's policy.
    expect(routingPolicyBase(policy, undefined)).toBe(policy);
    // The machine still shows what the last write was made over: that write, not undone.
    expect(routingPolicyBase({ ...policy }, last)).toBe(fallbackOn);
    // The machine shows a change since (that write, or another machine's): what it shows.
    const changed = { ...fallbackOn, prewalk: { ...fallbackOn.prewalk, auto: "on" as const } };
    expect(routingPolicyBase(changed, last)).toBe(changed);
  });
});
