import { RoutingPolicy, ServerSettingsError } from "@noli/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  makeRoutingWriteQueue,
  routingPatch,
  routingPolicyKey,
  routingReply,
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
const forNewThreads = (current: RoutingPolicy) => ({
  ...current,
  autoModel: { ...current.autoModel, forNewThreads: true },
});

/**
 * A machine that stores what it is sent and shows it at once, unless `lagging` holds its settings
 * back until `echo`. `expire` ends a wait for a policy it has not shown, as the real wait's
 * timeout does; a delivery is its settings changing in content, or `reconnect`. One that `compares`
 * refuses a write built on anything but what it stores.
 */
function machine(
  options: {
    readonly answer?: (policy: RoutingPolicy) => "taken" | "refused" | "unknown";
    readonly lagging?: boolean;
    readonly compares?: boolean;
    /** A newer machine: its policy has a field this build cannot read, so every write is refused. */
    readonly newer?: boolean;
  } = {},
) {
  let stored: RoutingPolicy | undefined = initial;
  let shown: RoutingPolicy | undefined = initial;
  const deliveryWatchers = new Set<() => void>();
  const deliver = () => {
    for (const watcher of deliveryWatchers) watcher();
  };
  let dropped = 0;
  let unconfirmed = 0;
  let changed = 0;
  let newer = 0;
  let pending = 0;
  const sent: RoutingPolicy[] = [];
  /** What each write was built on, as the machine showed it. */
  const basedOn: RoutingPolicy[] = [];
  const sends: Array<{ count: number; resolve: () => void }> = [];
  const waiting: Array<{ key: string; resolve: (shown: boolean) => void }> = [];
  const onWait: Array<() => void> = [];
  const showsKey = (key: string) => shown !== undefined && routingPolicyKey(shown) === key;
  const show = (policy: RoutingPolicy | undefined) => {
    const changed =
      policy === undefined || shown === undefined
        ? policy !== shown
        : routingPolicyKey(policy) !== routingPolicyKey(shown);
    shown = policy;
    if (changed) deliver();
    for (const wait of waiting.splice(0)) {
      if (showsKey(wait.key)) wait.resolve(true);
      else waiting.push(wait);
    }
  };
  const queue = makeRoutingWriteQueue({
    read: () => shown,
    watch: (onDelivery) => {
      deliveryWatchers.add(onDelivery);
      return () => deliveryWatchers.delete(onDelivery);
    },
    shows: (key) =>
      showsKey(key)
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            waiting.push({ key, resolve });
            for (const notify of onWait.splice(0)) notify();
          }),
    onPending: (count) => {
      pending = count;
    },
  });
  let onSend: (() => void) | undefined;
  const send = async (policy: RoutingPolicy, base: RoutingPolicy) => {
    sent.push(policy);
    basedOn.push(base);
    onSend?.();
    for (const wait of sends.splice(0)) {
      if (sent.length >= wait.count) wait.resolve();
      else sends.push(wait);
    }
    if (
      options.newer === true ||
      (options.compares === true &&
        stored !== undefined &&
        routingPolicyKey(base) !== routingPolicyKey(stored))
    ) {
      return { _tag: "changed" as const };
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
        changed: () => (changed += 1),
        newer: () => (newer += 1),
      }),
    sent,
    basedOn,
    /** Writes still queued or in flight, as `saving` reads them. */
    pending: () => pending,
    dropped: () => dropped,
    unconfirmed: () => unconfirmed,
    changed: () => changed,
    newer: () => newer,
    /** The machine sends the settings it stores. */
    echo: () => show(stored),
    /** Another device's write, which the machine sends at once. */
    elsewhere: (policy: RoutingPolicy | undefined) => {
      stored = policy;
      show(policy);
    },
    /** Another device's write that this device never hears of, until `echo` or `reconnect`. */
    unseen: (policy: RoutingPolicy) => {
      stored = policy;
    },
    reconnect: deliver,
    /** Runs as each write is sent, while it is in flight. */
    onSend: (hook: () => void) => {
      onSend = hook;
    },
    /** How many watches for a fresh account of the settings are open. */
    watching: () => deliveryWatchers.size,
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

describe("a routing write's patch", () => {
  it("says what it was built on only to a machine that compares", () => {
    expect(routingPatch(fallbackOn, initial, true)).toEqual({
      accountRouting: fallbackOn,
      accountRoutingExpected: initial,
    });
    expect(routingPatch(fallbackOn, initial, false)).toEqual({ accountRouting: fallbackOn });
  });
});

describe("a routing write's reply", () => {
  const failed = (error: unknown) =>
    AsyncResult.failure<{ readonly accountRouting: RoutingPolicy }, unknown>(Cause.fail(error));
  const settingsError = (operation: ServerSettingsError["operation"]) =>
    new ServerSettingsError({ settingsPath: "accountRouting", operation });

  it("tells a machine whose policy changed meanwhile apart from any other refusal", () => {
    expect(routingReply(failed(settingsError("routing-changed")), false)).toEqual({
      _tag: "changed",
    });
    expect(routingReply(failed(settingsError("write-file")), false)).toEqual({ _tag: "refused" });
    expect(routingReply(failed("routing-changed"), false)).toEqual({ _tag: "refused" });
  });

  it("carries what the machine stored, and a cut-off reply may have been taken", () => {
    expect(routingReply(AsyncResult.success({ accountRouting: fallbackOn }), false)).toEqual({
      _tag: "taken",
      stored: fallbackOn,
    });
    expect(routingReply(failed(settingsError("write-file")), true)).toEqual({ _tag: "unknown" });
  });
});

describe("routing policy writes", () => {
  it("build each write on the one before it, once the machine shows that one", async () => {
    const m = machine({ lagging: true });
    expect(m.write(setFallback(fallbackOn.apiKeyFallback))).toBe(true);
    expect(m.write(setAuto("on"))).toBe(true);
    await m.sentCount(1);
    // The second waits for the machine to show the first.
    expect(m.sent).toHaveLength(1);
    m.echo();
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
  });

  it("turn a setting on then off without the first coming back", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setFallback(initial.apiKeyFallback));
    await m.sentCount(1);
    m.echo();
    await m.sentCount(2);
    m.echo();
    await m.settled();
    m.write(forNewThreads);
    await m.sentCount(3);
    expect(m.sent[2]).toEqual(forNewThreads(initial));
  });

  it("build on another device's change the machine shows after this phone's write", async () => {
    const m = machine();
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    const elsewhere = withAuto(fallbackOn, "suggest");
    m.elsewhere(elsewhere);
    m.write(forNewThreads);
    await m.sentCount(2);
    // The other device's change survives, and the write says it was built on it, so a machine
    // that compares refuses it should that change in turn be overtaken.
    expect(m.sent[1]).toEqual(forNewThreads(elsewhere));
    expect(m.basedOn[1]).toEqual(elsewhere);
    expect(m.basedOn[0]).toEqual(initial);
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

  it("hold edits after one refused as built on a policy another device replaced unseen", async () => {
    const m = machine({ compares: true });
    const elsewhere = withAuto(initial, "suggest");
    m.unseen(elsewhere);
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    // Said once: the second was never sent on the same stale copy.
    expect(m.sent).toHaveLength(1);
    expect(m.changed()).toBe(1);
    expect(m.dropped()).toBe(0);
    expect(m.pending()).toBe(0);
    // A later burst is told the same, once.
    m.write(setAuto("on"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.changed()).toBe(2);
    // The hold's watch, and the refused policy's until fresh settings show another.
    expect(m.watching()).toBe(2);
    // Once the machine sends its settings, edits build on them and are taken.
    m.echo();
    expect(m.watching()).toBe(0);
    m.write(forNewThreads);
    await m.settled();
    expect(m.sent[1]).toEqual(forNewThreads(elsewhere));
    expect(m.basedOn[1]).toEqual(elsewhere);
    expect(m.changed()).toBe(2);
  });

  it("hold no edits after such a refusal when fresh settings arrived while it was in flight", async () => {
    const m = machine({ compares: true });
    const elsewhere = withAuto(initial, "suggest");
    // Another device changes routing and back; this device hears of both only meanwhile.
    m.unseen(elsewhere);
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.sentCount(1);
    m.elsewhere(elsewhere);
    m.elsewhere(initial);
    await m.settled();
    expect(m.changed()).toBe(1);
    expect(m.watching()).toBe(0);
    expect(m.sent[1]).toEqual(withAuto(initial, "on"));
  });

  it("say a machine is newer once it refuses again what fresh settings showed unchanged", async () => {
    const m = machine({ newer: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    // Once: taken as this device's copy being behind.
    expect(m.changed()).toBe(1);
    expect(m.newer()).toBe(0);
    // Fresh settings, the same policy, and refused again: the machine runs a newer Noli.
    m.reconnect();
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(m.newer()).toBe(1);
    expect(m.changed()).toBe(1);
    expect(m.sent).toHaveLength(2);
    // Held: a later burst sends nothing, and is said once.
    m.write(setAuto("on"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.sent).toHaveLength(2);
    expect(m.newer()).toBe(2);
    // The hold's watch, and the refused policy's, which the machine still shows.
    expect(m.watching()).toBe(2);
    expect(m.pending()).toBe(0);
  });

  it("count no refusal as a newer machine's once the machine shows another policy", async () => {
    const m = machine({ compares: true });
    const elsewhere = withAuto(initial, "suggest");
    m.unseen(elsewhere);
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    expect(m.changed()).toBe(1);
    // Fresh settings show another device's policy, and back again; then refused once more on it.
    m.echo();
    m.elsewhere(initial);
    m.unseen(withAuto(initial, "on"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.newer()).toBe(0);
    expect(m.changed()).toBe(2);
  });

  it("count no refusal as a newer machine's when fresh settings came while it was in flight", async () => {
    let refusals = 0;
    const m = machine({
      answer: () => "taken",
      compares: true,
    });
    const elsewhere = withAuto(initial, "suggest");
    // Each send is refused as changed while an unrelated delivery comes in flight.
    m.unseen(elsewhere);
    m.onSend(() => {
      refusals += 1;
      m.reconnect();
    });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(refusals).toBe(2);
    expect(m.newer()).toBe(0);
    expect(m.changed()).toBe(2);
  });

  it("count no refusal as a newer machine's when another policy shows while it is refused", async () => {
    const m = machine({ compares: true });
    m.unseen(withAuto(initial, "suggest"));
    m.write(forNewThreads);
    await m.settled();
    // Fresh settings, the same policy shown; then, as the next write is out, another device's.
    m.reconnect();
    m.onSend(() => m.elsewhere(withAuto(initial, "on")));
    m.write(forNewThreads);
    await m.settled();
    expect(m.newer()).toBe(0);
    expect(m.changed()).toBe(2);
  });

  it("forget a refusal once the machine shows another policy, however briefly", async () => {
    const m = machine({ compares: true });
    m.unseen(withAuto(initial, "suggest"));
    m.write(forNewThreads);
    await m.settled();
    // Fresh settings, still the same policy; then another device's, and back, before any write.
    m.unseen(initial);
    m.reconnect();
    m.elsewhere(withAuto(initial, "on"));
    m.elsewhere(initial);
    m.unseen(withAuto(initial, "suggest"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.newer()).toBe(0);
    expect(m.changed()).toBe(2);
  });

  it("forget a refusal once a write is taken", async () => {
    const m = machine({ compares: true });
    m.unseen(withAuto(initial, "suggest"));
    m.write(forNewThreads);
    await m.settled();
    // Fresh settings showing the same policy (a reconnect), and the machine back on it meanwhile:
    // the next write is taken.
    m.unseen(initial);
    m.reconnect();
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.settled();
    expect(m.sent).toHaveLength(2);
    // Another device puts the first policy back, then changes it unseen: refused once, as changed.
    m.elsewhere(initial);
    m.unseen(withAuto(initial, "on"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.changed()).toBe(2);
    expect(m.newer()).toBe(0);
  });

  it("refuse, and say so, edits after a write the machine never shows, until it connects again", async () => {
    const m = machine({ lagging: true });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.expire();
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.unconfirmed()).toBe(1);
    expect(m.dropped()).toBe(1);
    // A later edit is refused too, and said to be again, once per burst: the policy shown may
    // lack the first.
    m.write(setAuto("suggest"));
    m.write(forNewThreads);
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.dropped()).toBe(2);
    expect(m.pending()).toBe(0);
    expect(m.watching()).toBe(1);
    // Once the machine connects again, edits start from what it shows, and the watch ends.
    m.reconnect();
    expect(m.watching()).toBe(0);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(initial, "on"));
  });

  it("refuse edits after a write with no reply, until the machine's settings change", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    m.write(setFallback(fallbackOn.apiKeyFallback));
    m.write(setAuto("on"));
    await m.settled();
    expect(m.sent).toHaveLength(1);
    expect(m.unconfirmed()).toBe(1);
    expect(m.dropped()).toBe(1);
    // The machine shows it took the write after all: later edits build on it.
    m.elsewhere(fallbackOn);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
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

  it("take a write with no reply as confirmed when the machine already shows it", async () => {
    const m = machine({
      answer: (policy) => (policy.apiKeyFallback !== initial.apiKeyFallback ? "unknown" : "taken"),
    });
    // The machine shows the write before the reply is lost.
    m.write(setFallback(fallbackOn.apiKeyFallback));
    await m.sentCount(1);
    m.elsewhere(fallbackOn);
    await m.settled();
    expect(m.unconfirmed()).toBe(0);
    m.write(setAuto("on"));
    await m.sentCount(2);
    expect(m.sent[1]).toEqual(withAuto(fallbackOn, "on"));
    await m.settled();
    expect(m.pending()).toBe(0);
  });
});
