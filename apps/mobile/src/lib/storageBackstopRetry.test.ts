import { describe, expect, it } from "vite-plus/test";

import { protectUntilDone } from "./storageBackstopRetry";

function harness(results: ReadonlyArray<boolean>) {
  const available = Promise.withResolvers<void>();
  const listeners = new Set<() => void>();
  let attempts = 0;
  let refusals = 0;
  let settled = false;
  const done = protectUntilDone({
    protect: () => results[attempts++] ?? true,
    whenAvailable: () => available.promise,
    onForeground: (listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    onRefused: () => {
      refusals += 1;
    },
  }).then(() => {
    settled = true;
  });
  const flush = async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  };
  return {
    available,
    listeners,
    done,
    flush,
    foreground: () => [...listeners].forEach((listener) => listener()),
    state: () => ({ attempts, refusals, settled }),
  };
}

describe("protectUntilDone", () => {
  it("settles at once when the first attempt succeeds", async () => {
    const test = harness([true]);
    await test.done;
    expect(test.state()).toEqual({ attempts: 1, refusals: 0, settled: true });
  });

  it("tries again once protected data is readable when a locked launch refuses", async () => {
    const test = harness([false, true]);
    await test.flush();
    expect(test.state()).toEqual({ attempts: 1, refusals: 0, settled: false });
    test.available.resolve();
    await test.done;
    expect(test.state()).toEqual({ attempts: 2, refusals: 0, settled: true });
  });

  it("stays closed while iOS keeps refusing, and opens on a later foreground", async () => {
    const test = harness([false, false, false, true]);
    test.available.resolve();
    await test.flush();
    expect(test.state()).toEqual({ attempts: 2, refusals: 1, settled: false });
    test.foreground();
    await test.flush();
    expect(test.state()).toEqual({ attempts: 3, refusals: 1, settled: false });
    test.foreground();
    await test.done;
    expect(test.state()).toEqual({ attempts: 4, refusals: 1, settled: true });
    expect(test.listeners.size).toBe(0);
  });
});
