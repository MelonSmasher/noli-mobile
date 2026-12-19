import { describe, expect, it } from "vite-plus/test";

import { createStorageGate } from "./storageGate";

async function flush() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

/**
 * A gate with stand-in native steps: `unlock()` makes protected data readable (and fires the
 * unlock event); `wipeResults` is what each wipe attempt does in turn.
 */
function harness(options: {
  readonly locked?: boolean;
  readonly wipeResults?: ReadonlyArray<"wiped" | "already-done" | Error>;
  readonly backstop?: Promise<void>;
}) {
  const gate = createStorageGate();
  let locked = options.locked ?? false;
  const waiting = new Set<() => void>();
  const signals = new Set<() => void>();
  const calls: string[] = [];
  let wipeAttempts = 0;
  let stuck = 0;
  const settled = { wipe: false, ready: false, gate: false };
  void gate.whenLegacyWipeDone().then(() => (settled.wipe = true));
  void gate.whenStorageReady().then(() => (settled.ready = true));
  const steps = {
    waitForProtectedData: () =>
      locked ? new Promise<void>((resolve) => waiting.add(resolve)) : Promise.resolve(),
    whenBackstopHolds: () => {
      calls.push("backstop");
      return options.backstop ?? Promise.resolve();
    },
    runLegacyWipe: async () => {
      calls.push("wipe");
      if (locked) throw new Error("protected data is not available");
      const result = options.wipeResults?.[wipeAttempts++] ?? "wiped";
      if (result instanceof Error) throw result;
      return result;
    },
    onRetrySignal: (listener: () => void) => {
      signals.add(listener);
      return { remove: () => signals.delete(listener) };
    },
    onStuck: () => {
      stuck += 1;
    },
    warn: () => {},
  };
  const done = gate.start(steps).then(() => (settled.gate = true));
  return {
    gate,
    steps,
    calls,
    done,
    settled,
    signals,
    stuck: () => stuck,
    unlock: () => {
      locked = false;
      for (const resolve of waiting) resolve();
      waiting.clear();
      for (const listener of signals) listener();
    },
    retry: () => [...signals].forEach((listener) => listener()),
  };
}

describe("the storage gate", () => {
  it("wipes once protected data is readable, then opens storage", async () => {
    const test = harness({});
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe"]);
    expect(test.settled).toEqual({ wipe: true, ready: true, gate: true });
  });

  it("waits through a launch while the phone is locked, then recovers on unlock", async () => {
    const test = harness({ locked: true });
    await flush();
    // Nothing touches storage while the phone is locked, and nothing fails either.
    expect(test.calls).toEqual([]);
    expect(test.settled).toEqual({ wipe: false, ready: false, gate: false });

    test.unlock();
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe"]);
    expect(test.settled).toEqual({ wipe: true, ready: true, gate: true });
    expect(test.stuck()).toBe(0);
  });

  it("does not wipe before the backup backstop holds", async () => {
    const backstop = Promise.withResolvers<void>();
    const test = harness({ backstop: backstop.promise });
    await flush();
    expect(test.calls).toEqual(["backstop"]);
    expect(test.settled.wipe).toBe(false);

    backstop.resolve();
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe"]);
  });

  it("keeps storage closed while the wipe's marker cannot be read, and asks for a relaunch", async () => {
    const unreadable = new Error("The wipe's marker could not be read.");
    const test = harness({ wipeResults: [unreadable, unreadable, unreadable] });
    await flush();
    // Tried again at once, then the user is asked to relaunch; never taken as "no marker".
    expect(test.calls).toEqual(["backstop", "wipe", "wipe"]);
    expect(test.stuck()).toBe(1);
    expect(test.settled).toEqual({ wipe: false, ready: false, gate: false });

    test.retry();
    await flush();
    expect(test.calls.filter((call) => call === "wipe")).toHaveLength(3);
    expect(test.settled.ready).toBe(false);

    test.retry();
    await test.done;
    expect(test.calls.filter((call) => call === "wipe")).toHaveLength(4);
    expect(test.settled).toEqual({ wipe: true, ready: true, gate: true });
    expect(test.signals.size).toBe(0);
    expect(test.stuck()).toBe(1);
  });

  it("tries a failed wipe again before asking anything", async () => {
    const test = harness({ wipeResults: [new Error("a file would not go"), "wiped"] });
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe", "wipe"]);
    expect(test.stuck()).toBe(0);
  });

  it("settles the Mesh hook on a launch after the wipe has already run", async () => {
    const test = harness({ wipeResults: ["already-done"] });
    await test.done;
    expect(test.settled).toEqual({ wipe: true, ready: true, gate: true });
  });

  it("runs once however often it is started", async () => {
    const test = harness({});
    expect(test.gate.start(test.steps)).toBe(test.gate.start(test.steps));
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe"]);
  });
});
