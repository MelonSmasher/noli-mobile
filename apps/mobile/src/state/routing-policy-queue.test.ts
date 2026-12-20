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
  let unconfirmed = 0;
  /** Each time the machine sends its settings, a new one, as a fresh config object is. */
  let revision = 0;
  const showsKey = (key: string) => shown !== undefined && routingPolicyKey(shown) === key;
  const notify = () => {
    for (const wait of waiting.splice(0)) {
      if (showsKey(wait.key)) wait.resolve(true);
      else waiting.push(wait);
    }
  };
  const queue = makeRoutingWriteQueue({
    read: () => shown,
    revision: () => revision,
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
      queue.enqueue({
        change,
        send,
        unconfirmed: () => (unconfirmed += 1),
        dropped: () => (dropped += 1),
      }),
    sent,
    dropped: () => dropped,
    unconfirmed: () => unconfirmed,
    /** The machine sends its settings, with what it stores. */
    echo: () => {
      shown = stored;
      revision += 1;
      notify();
    },
    /** Another device's write, which the machine sends at once. */
    elsewhere: (policy: RoutingPolicy | undefined) => {
      stored = policy;
      shown = policy;
      revision += 1;
      notify();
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
    // Another device's change arrives first: the second write still waits.
    const suggest = { ...initial, prewalk: { ...initial.prewalk, auto: "suggest" as const } };
    m.elsewhere(suggest);
    await Promise.resolve();
    expect(m.sent).toHaveLength(1);
    // The machine then applies this phone's write, which replaces the whole policy, and shows it.
    m.elsewhere({ ...initial, apiKeyFallback: !initial.apiKeyFallback });
    await m.sentCount(2);
    expect(m.sent[1]).toEqual({
      ...initial,
      apiKeyFallback: !initial.apiKeyFallback,
      prewalk: { ...initial.prewalk, auto: "on" },
    });
  });

  it("refuses, and says so, writes after one the machine never shows, until it shows its settings again", async () => {
    const m = machine();
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.expire();
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.unconfirmed()).toBe(1);
    expect(m.dropped()).toBe(1);
    // A later write is refused too: the policy shown may lack the first.
    m.write(setAuto("on"));
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.dropped()).toBe(2);
    // Once the machine sends its settings (here holding the first write), writes start from them.
    m.echo();
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual({
      ...initial,
      apiKeyFallback: !initial.apiKeyFallback,
      prewalk: { ...initial.prewalk, auto: "on" },
    });
  });

  it("drops what is queued behind a write that got no reply", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    m.write(setFallback(!initial.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.unconfirmed()).toBe(1);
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
