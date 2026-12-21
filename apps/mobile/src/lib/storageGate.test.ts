import { describe, expect, it } from "vite-plus/test";

import { createStorageGate, type StorageOpening } from "./storageGate";

async function flush() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

type OpenResult = "ready" | "locked" | "unavailable" | Error;

/**
 * A gate with stand-in native steps: `unlock()` makes protected data readable (and fires the
 * unlock event); `wipeResults` and `openResults` are what each attempt does in turn.
 */
function harness(options: {
  readonly locked?: boolean;
  readonly wipeResults?: ReadonlyArray<"wiped" | "already-done" | Error>;
  readonly openResults?: ReadonlyArray<OpenResult>;
  readonly backstop?: Promise<void>;
}) {
  const gate = createStorageGate<string>();
  let locked = options.locked ?? false;
  const waiting = new Set<() => void>();
  const signals = new Set<() => void>();
  const calls: string[] = [];
  let wipeAttempts = 0;
  let openAttempts = 0;
  let stuck = 0;
  const settled = { wipe: false, ready: false, gate: false, opened: null as string | null };
  void gate.whenLegacyWipeDone().then(() => (settled.wipe = true));
  void gate.whenStorageReady().then(() => (settled.ready = true));
  void gate.whenStorageOpened().then((opened) => (settled.opened = opened));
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
    openStorage: async (): Promise<StorageOpening<string>> => {
      calls.push("open");
      const result = locked ? "locked" : (options.openResults?.[openAttempts++] ?? "ready");
      if (result instanceof Error) throw result;
      return result === "ready" ? { state: "ready", storage: "database" } : { state: result };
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
    lock: () => {
      locked = true;
    },
    unlock: () => {
      locked = false;
      for (const resolve of waiting) resolve();
      waiting.clear();
      for (const listener of signals) listener();
    },
    retry: () => [...signals].forEach((listener) => listener()),
  };
}

const OPEN = { wipe: true, ready: true, gate: true, opened: "database" };

describe("the storage gate", () => {
  it("wipes once protected data is readable, then opens storage", async () => {
    const test = harness({});
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe", "open"]);
    expect(test.settled).toEqual(OPEN);
  });

  it("waits through a launch while the phone is locked, then recovers on unlock", async () => {
    const test = harness({ locked: true });
    await flush();
    // Nothing touches storage while the phone is locked, and nothing fails either.
    expect(test.calls).toEqual([]);
    expect(test.settled).toEqual({ wipe: false, ready: false, gate: false, opened: null });

    test.unlock();
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe", "open"]);
    expect(test.settled).toEqual(OPEN);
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
    expect(test.calls).toEqual(["backstop", "wipe", "open"]);
  });

  it("keeps storage closed while the wipe's marker cannot be read, and asks for a relaunch", async () => {
    const unreadable = new Error("The wipe's marker could not be read.");
    const test = harness({ wipeResults: [unreadable, unreadable, unreadable] });
    await flush();
    // Tried again at once, then the user is asked to relaunch; never taken as "no marker".
    expect(test.calls).toEqual(["backstop", "wipe", "wipe"]);
    expect(test.stuck()).toBe(1);
    expect(test.settled).toEqual({ wipe: false, ready: false, gate: false, opened: null });

    test.retry();
    await flush();
    expect(test.calls.filter((call) => call === "wipe")).toHaveLength(3);
    expect(test.settled.ready).toBe(false);

    test.retry();
    await test.done;
    expect(test.calls.filter((call) => call === "wipe")).toHaveLength(4);
    expect(test.settled).toEqual(OPEN);
    expect(test.signals.size).toBe(0);
  });

  it("tries a failed wipe again before asking anything", async () => {
    const test = harness({ wipeResults: [new Error("a file would not go"), "wiped"] });
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe", "wipe", "open"]);
    expect(test.stuck()).toBe(0);
  });

  it("settles the Mesh hook on a launch after the wipe has already run", async () => {
    const test = harness({ wipeResults: ["already-done"] });
    await test.done;
    expect(test.settled).toEqual(OPEN);
  });

  it("waits for the unlock while the vault's key is locked, without asking for a relaunch", async () => {
    const test = harness({ openResults: ["locked", "locked", "locked"] });
    await flush();
    // The wipe is done, so Mesh may go on while the database waits.
    expect(test.settled).toEqual({ wipe: true, ready: false, gate: false, opened: null });
    expect(test.calls).toEqual(["backstop", "wipe", "open", "open"]);
    expect(test.stuck()).toBe(0);

    test.retry();
    await flush();
    expect(test.settled.ready).toBe(false);

    test.retry();
    await test.done;
    expect(test.settled).toEqual(OPEN);
    expect(test.stuck()).toBe(0);
  });

  it("asks for a relaunch while the vault is unavailable or the database does not open", async () => {
    const test = harness({
      openResults: ["unavailable", new Error("SQLITE_AUTH"), new Error("SQLITE_AUTH"), "ready"],
    });
    await flush();
    expect(test.stuck()).toBe(1);
    expect(test.settled).toEqual({ wipe: true, ready: false, gate: false, opened: null });

    test.retry();
    await flush();
    expect(test.settled.ready).toBe(false);

    test.retry();
    await test.done;
    expect(test.settled).toEqual(OPEN);
  });

  it("does not miss an unlock that arrives while an attempt is running", async () => {
    const gate = createStorageGate<string>();
    const signals = new Set<() => void>();
    const second = Promise.withResolvers<StorageOpening<string>>();
    let attempts = 0;
    const done = gate.start({
      waitForProtectedData: async () => {},
      whenBackstopHolds: async () => {},
      runLegacyWipe: async () => "wiped",
      openStorage: async () => {
        attempts += 1;
        if (attempts === 1) return { state: "locked" };
        if (attempts === 2) return second.promise;
        return { state: "ready", storage: "database" };
      },
      onRetrySignal: (listener) => {
        signals.add(listener);
        return { remove: () => signals.delete(listener) };
      },
      onStuck: () => {},
      warn: () => {},
    });
    await flush();
    expect(attempts).toBe(2);
    // The unlock comes while the second attempt still reads the keystore as locked.
    for (const listener of signals) listener();
    second.resolve({ state: "locked" });
    await done;
    expect(attempts).toBe(3);
    await expect(gate.whenStorageOpened()).resolves.toBe("database");
  });

  it("runs once however often it is started", async () => {
    const test = harness({});
    expect(test.gate.start(test.steps)).toBe(test.gate.start(test.steps));
    await test.done;
    expect(test.calls).toEqual(["backstop", "wipe", "open"]);
  });
});
