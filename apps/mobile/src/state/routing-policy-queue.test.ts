import { RoutingPolicy } from "@noli/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  makeRoutingWriteQueue,
  routingPolicyKey,
  type RoutingSendOutcome,
} from "./routing-policy-queue";

const initial = Schema.decodeSync(RoutingPolicy)({});
const setFallback = (apiKeyFallback: boolean) => (current: RoutingPolicy) => ({
  ...current,
  apiKeyFallback,
});
const setAuto = (auto: "off" | "on") => (current: RoutingPolicy) => ({
  ...current,
  prewalk: { ...current.prewalk, auto },
});

/**
 * A machine that stores what it is sent and shows it once `echo` runs; `expire` ends a wait for
 * a policy it has not shown, as the real wait's timeout does.
 */
function machine(
  options: { readonly answer?: (policy: RoutingPolicy) => RoutingSendOutcome } = {},
) {
  let stored: RoutingPolicy | undefined = initial;
  let shown: RoutingPolicy | undefined = initial;
  const sent: RoutingPolicy[] = [];
  const sends: Array<{ count: number; resolve: () => void }> = [];
  const waiting: Array<{ key: string; resolve: (shown: boolean) => void }> = [];
  const onWait: Array<() => void> = [];
  let dropped = 0;
  const showsKey = (key: string) => shown !== undefined && routingPolicyKey(shown) === key;
  const queue = makeRoutingWriteQueue({
    read: () => shown,
    shows: (key) =>
      showsKey(key)
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            waiting.push({ key, resolve });
            for (const notify of onWait.splice(0)) notify();
          }),
    onPending: () => undefined,
  });
  const send = async (policy: RoutingPolicy) => {
    sent.push(policy);
    for (const wait of sends.splice(0)) {
      if (sent.length >= wait.count) wait.resolve();
      else sends.push(wait);
    }
    const outcome = options.answer?.(policy) ?? "taken";
    if (outcome === "taken") stored = policy;
    return outcome;
  };
  return {
    write: (change: (current: RoutingPolicy) => RoutingPolicy) =>
      queue.enqueue({ change, send, dropped: () => (dropped += 1) }),
    sent,
    dropped: () => dropped,
    echo: () => {
      shown = stored;
      for (const wait of waiting.splice(0)) {
        if (showsKey(wait.key)) wait.resolve(true);
        else waiting.push(wait);
      }
    },
    /** Another device's write, shown at once. */
    elsewhere: (policy: RoutingPolicy | undefined) => {
      shown = policy;
      stored = policy;
    },
    /** Once the queue waits for the machine to show a write, ends that wait unanswered. */
    expire: async () => {
      if (waiting.length === 0) await new Promise<void>((resolve) => onWait.push(resolve));
      for (const wait of waiting.splice(0)) wait.resolve(false);
    },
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

  it("waits for the write itself, not another device's change before it shows", async () => {
    const m = machine();
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.sentCount(1);
    // Another device changes something else first: the second still waits.
    m.elsewhere({ ...initial, schedules: {} });
    await Promise.resolve();
    expect(m.sent).toHaveLength(1);
    // The machine then shows this phone's write.
    m.elsewhere({ ...initial, apiKeyFallback: !initial.apiKeyFallback });
    m.echo();
    await m.sentCount(2);
    expect(m.sent[1]?.apiKeyFallback).toBe(!initial.apiKeyFallback);
  });

  it("drops, and says so, what is queued behind a write the machine never shows", async () => {
    const m = machine();
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.expire();
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.dropped()).toBe(1);
    // Once the queue has drained, a new write starts from what the machine shows.
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]?.prewalk.auto).toBe("on");
  });

  it("drops what is queued behind a write that got no reply", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.dropped()).toBe(1);
  });

  it("never carries a refused write into the next", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "refused" : "taken"),
    });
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
    m.elsewhere(initial);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent.at(-1)).toEqual({ ...initial, prewalk: { ...initial.prewalk, auto: "on" } });
  });

  it("sends nothing for a change that changes nothing, or before the policy loads", async () => {
    const m = machine();
    m.write((current) => current);
    await m.settled();
    expect(m.sent).toHaveLength(0);
    m.elsewhere(undefined);
    expect(m.write(setAuto("on"))).toBe(false);
  });

  it("reads one policy as one, whatever order its keys came in", () => {
    const reordered = Object.fromEntries(Object.entries(initial).reverse()) as RoutingPolicy;
    expect(routingPolicyKey(reordered)).toBe(routingPolicyKey(initial));
  });
});
