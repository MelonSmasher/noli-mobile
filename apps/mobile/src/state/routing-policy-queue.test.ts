import { RoutingPolicy } from "@noli/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { makeRoutingWriteQueue, routingPolicyKey } from "./routing-policy-queue";

const initial = Schema.decodeSync(RoutingPolicy)({});
const setFallback = (apiKeyFallback: boolean) => (current: RoutingPolicy) => ({
  ...current,
  apiKeyFallback,
});
const setAuto = (auto: "off" | "on") => (current: RoutingPolicy) => ({
  ...current,
  prewalk: { ...current.prewalk, auto },
});

/** A machine that stores what it is sent and shows it once `echo` runs. */
function machine(options: { readonly refuse?: (policy: RoutingPolicy) => boolean } = {}) {
  let stored: RoutingPolicy | undefined = initial;
  let shown: RoutingPolicy | undefined = initial;
  const sent: RoutingPolicy[] = [];
  const sends: Array<{ count: number; resolve: () => void }> = [];
  const waiting: Array<{ before: string; resolve: () => void }> = [];
  const echo = () => {
    shown = stored;
    for (const wait of waiting.splice(0)) {
      if (shown === undefined || routingPolicyKey(shown) !== wait.before) wait.resolve();
      else waiting.push(wait);
    }
  };
  const queue = makeRoutingWriteQueue({
    read: () => shown,
    // As the real one, it looks at once: the machine may show the write already.
    shows: (before) =>
      shown !== undefined && routingPolicyKey(shown) !== before
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiting.push({ before, resolve })),
    onPending: () => undefined,
  });
  const send = async (policy: RoutingPolicy) => {
    sent.push(policy);
    for (const wait of sends.splice(0)) {
      if (sent.length >= wait.count) wait.resolve();
      else sends.push(wait);
    }
    if (options.refuse?.(policy) === true) return false;
    stored = policy;
    return true;
  };
  return {
    write: (change: (current: RoutingPolicy) => RoutingPolicy) => queue.enqueue({ change, send }),
    sent,
    echo,
    setShown: (policy: RoutingPolicy | undefined) => {
      shown = policy;
      stored = policy;
    },
    /** Resolves once `count` policies have been sent. */
    sentCount: (count: number) =>
      sent.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => sends.push({ count, resolve })),
    settled: queue.settled,
  };
}

describe("routing policy writes", () => {
  it("build each write on the one before it, once the machine shows that one", async () => {
    const m = machine();
    expect(m.write(setFallback(!initial.apiKeyFallback))).toBe(true);
    expect(m.write(setAuto("on"))).toBe(true);
    await m.sentCount(1);
    // The second waits for the machine to show the first.
    expect(m.sent).toHaveLength(1);
    m.echo();
    await m.sentCount(2);
    expect(m.sent[1]).toEqual({
      ...initial,
      apiKeyFallback: !initial.apiKeyFallback,
      prewalk: { ...initial.prewalk, auto: "on" },
    });
  });

  it("never carries a refused write into the next", async () => {
    const m = machine({ refuse: (policy) => policy.apiKeyFallback !== initial.apiKeyFallback });
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual({ ...initial, prewalk: { ...initial.prewalk, auto: "on" } });
  });

  it("starts from what the machine shows, not a write another device has since replaced", async () => {
    const m = machine();
    m.write(setFallback(!initial.apiKeyFallback));
    await m.sentCount(1);
    m.echo();
    await m.settled();
    // Another device puts the old policy back; the next change starts from it.
    m.setShown(initial);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent.at(-1)).toEqual({ ...initial, prewalk: { ...initial.prewalk, auto: "on" } });
  });

  it("sends nothing for a change that changes nothing, or before the policy loads", async () => {
    const m = machine();
    m.write((current) => current);
    await m.settled();
    expect(m.sent).toHaveLength(0);
    m.setShown(undefined);
    expect(m.write(setAuto("on"))).toBe(false);
  });
});
