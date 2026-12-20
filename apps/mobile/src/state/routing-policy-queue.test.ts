import { RoutingPolicy } from "@noli/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  makeRoutingWriteQueue,
  REPLIED_MS,
  routingPolicyKey,
  UNCONFIRMED_MS,
} from "./routing-policy-queue";

const initial = Schema.decodeSync(RoutingPolicy)({});
const fallbackOn = { ...initial, apiKeyFallback: !initial.apiKeyFallback };
const setFallback = (apiKeyFallback: boolean) => (current: RoutingPolicy) => ({
  ...current,
  apiKeyFallback,
});
const setAuto = (auto: "off" | "suggest" | "on") => (current: RoutingPolicy) => ({
  ...current,
  prewalk: { ...current.prewalk, auto },
});
const withAuto = (policy: RoutingPolicy, auto: "off" | "suggest" | "on") => setAuto(auto)(policy);

/**
 * A machine that stores what it is sent and, as the real one does, sends its settings before it
 * replies, unless `lagging` holds them back until `echo`. Its revision changes only when the
 * settings it shows change in content.
 */
function machine(
  options: {
    readonly answer?: (policy: RoutingPolicy) => "taken" | "refused" | "unknown";
    readonly lagging?: boolean;
  } = {},
) {
  let stored: RoutingPolicy | undefined = initial;
  let shown: RoutingPolicy | undefined = initial;
  let revision = 0;
  let clock = 0;
  let dropped = 0;
  let unconfirmed = 0;
  const sent: RoutingPolicy[] = [];
  const sends: Array<{ count: number; resolve: () => void }> = [];
  const watchers = new Set<() => void>();
  const show = (policy: RoutingPolicy | undefined) => {
    const changed =
      policy === undefined || shown === undefined
        ? policy !== shown
        : routingPolicyKey(policy) !== routingPolicyKey(shown);
    if (changed) revision += 1;
    shown = policy;
    for (const watcher of watchers) watcher();
  };
  const queue = makeRoutingWriteQueue({
    read: () => shown,
    revision: () => revision,
    watch: (onChange) => {
      watchers.add(onChange);
      return () => watchers.delete(onChange);
    },
    now: () => clock,
    onPending: () => undefined,
  });
  const send = async (policy: RoutingPolicy) => {
    sent.push(policy);
    for (const wait of sends.splice(0)) {
      if (sent.length >= wait.count) wait.resolve();
      else sends.push(wait);
    }
    const answer = options.answer?.(policy) ?? "taken";
    if (answer === "refused") return { _tag: "refused" as const };
    if (answer === "unknown") return { _tag: "unknown" as const };
    stored = policy;
    if (options.lagging !== true) show(stored);
    return { _tag: "taken" as const, stored: policy };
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
    /** The machine sends the settings it stores. */
    echo: () => show(stored),
    /** The machine's settings arrive as they were after an earlier write. */
    echoOf: (policy: RoutingPolicy) => show(policy),
    /** Another device's write, which the machine sends at once. */
    elsewhere: (policy: RoutingPolicy | undefined) => {
      stored = policy;
      show(policy);
    },
    pass: (ms: number) => {
      clock += ms;
    },
    sentCount: (count: number) =>
      sent.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => sends.push({ count, resolve })),
    settled: queue.settled,
  };
}

describe("routing policy writes", () => {
  it("build each write on the one before it", async () => {
    const m = machine();
    expect(m.write(setFallback(fallbackOn.apiKeyFallback))).toBe(true);
    expect(m.write(setAuto("on"))).toBe(true);
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
  });

  it("build on what the machine replied it stored while its settings have not arrived", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    // The first write's settings are late; the next still holds it.
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
  });

  it("keep a later write when the settings of an earlier one arrive late", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("suggest"));
    await m.sentCount(2);
    await m.settled();
    // The first write's settings arrive after the second's reply: older, so not the base.
    m.echoOf(fallbackOn);
    m.write((current) => ({
      ...current,
      autoModel: { ...current.autoModel, forNewThreads: true },
    }));
    await m.sentCount(3);
    expect(m.sent[2]).toEqual({
      ...withAuto(fallbackOn, "suggest"),
      autoModel: { ...initial.autoModel, forNewThreads: true },
    });
  });

  it("build on another device's change once the machine has shown this phone's write", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    // This write's settings arrive, then another device's later write, both before the next edit.
    m.echo();
    const elsewhere = withAuto(fallbackOn, "suggest");
    m.elsewhere(elsewhere);
    m.write((current) => ({
      ...current,
      autoModel: { ...current.autoModel, forNewThreads: true },
    }));
    await m.sentCount(2);
    // The other device's change survives.
    expect(m.sent[1]).toEqual({
      ...elsewhere,
      autoModel: { ...initial.autoModel, forNewThreads: true },
    });
  });

  it("take the settings shown as they are when a write's own never arrive for a while", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    m.pass(REPLIED_MS);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(initial, "on"));
  });

  it("never carry a refused write into the next", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "refused" : "taken"),
    });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(initial, "on"));
  });

  it("refuse, and say so, writes after one with no reply until the settings change", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.unconfirmed()).toBe(1);
    expect(m.dropped()).toBe(1);
    // Settings sent again unchanged say nothing new: still refused.
    m.echo();
    m.write(setAuto("on"));
    await m.settled();
    expect(m.dropped()).toBe(2);
    // The machine shows it took the write after all: later writes build on it.
    m.elsewhere(fallbackOn);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
  });

  it("take the settings shown as they are a long while after a write with no reply", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    m.pass(UNCONFIRMED_MS);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(initial, "on"));
  });

  it("start from what the machine shows, not a write another device has since replaced", async () => {
    const m = machine();
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    // Another device puts the old policy back; the next change starts from it.
    m.elsewhere(initial);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent.at(-1)).toEqual(withAuto(initial, "on"));
  });

  it("send nothing for a change that changes nothing, or before the policy loads", async () => {
    const m = machine();
    m.write((current) => current);
    await m.settled();
    expect(m.sent).toHaveLength(0);
    m.elsewhere(undefined);
    expect(m.write(setAuto("on"))).toBe(false);
  });

  it("read one policy as one, whatever order its keys came in", () => {
    const reordered = Object.fromEntries(Object.entries(initial).reverse()) as RoutingPolicy;
    expect(routingPolicyKey(reordered)).toBe(routingPolicyKey(initial));
  });
});
