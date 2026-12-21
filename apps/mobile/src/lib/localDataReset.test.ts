import { describe, expect, it } from "vite-plus/test";

import { createLocalDataReset, type OpeningResult, type ResetSteps } from "./localDataReset";

function deferred<A>() {
  let resolve!: (value: A) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<A>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function recorder(over: Partial<ResetSteps> = {}) {
  const calls: string[] = [];
  const steps: ResetSteps = {
    resetCache: async () => {
      calls.push("erase");
      return true;
    },
    gateStopped: () => false,
    retry: () => calls.push("retry"),
    warn: () => calls.push("warn"),
    ...over,
  };
  return { calls, steps };
}

const same = (result: OpeningResult) => result;

/** An attempt that ended as `result`. */
async function attempted(guard: ReturnType<typeof createLocalDataReset>, result: OpeningResult) {
  await guard.opening(async () => result, same);
}

describe("resetting the local data when storage stays closed", () => {
  it("is not offered, and erases nothing, until the vault failed on its key", async () => {
    for (const before of [[], ["locked"], ["failed"], ["opened"]] as OpeningResult[][]) {
      const guard = createLocalDataReset();
      for (const result of before) await attempted(guard, result);
      const { calls, steps } = recorder();
      expect(guard.allowed()).toBe(false);
      expect(await guard.reset(steps)).toBe("declined");
      expect(calls).toEqual([]);
    }
  });

  it("is not offered once a later attempt failed for another reason", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    await expect(
      guard.opening(async () => {
        throw new Error("migration");
      }, same),
    ).rejects.toThrow("migration");
    expect(guard.allowed()).toBe(false);
  });

  it("erases, then has the running gate try again at once", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    expect(guard.allowed()).toBe(true);
    const { calls, steps } = recorder();
    expect(await guard.reset(steps)).toBe("retrying");
    expect(calls).toEqual(["erase", "retry"]);
    expect(guard.allowed()).toBe(false);
  });

  it("asks for a relaunch when the gate had stopped, and retries nothing", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const { calls, steps } = recorder({ gateStopped: () => true });
    expect(await guard.reset(steps)).toBe("relaunch");
    expect(calls).toEqual(["erase"]);
  });

  it("says when the erase failed, retries nothing, and still offers it", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const { calls, steps } = recorder({
      resetCache: async () => {
        throw new Error("ERR_CACHE_RESET");
      },
    });
    expect(await guard.reset(steps)).toBe("failed");
    expect(calls).toEqual(["warn"]);
    expect(guard.allowed()).toBe(true);
  });

  it("says when the vault refused because its key still loads, and offers it no more", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const { calls, steps } = recorder({ resetCache: async () => false });
    expect(await guard.reset(steps)).toBe("declined");
    expect(calls).toEqual([]);
    expect(guard.allowed()).toBe(false);
  });

  it("waits for an attempt in flight, and erases nothing if it opened storage", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const open = deferred<OpeningResult>();
    const attempt = guard.opening(() => open.promise, same);
    const { calls, steps } = recorder();
    const reset = guard.reset(steps);
    open.resolve("opened");
    await attempt;
    expect(await reset).toBe("declined");
    expect(calls).toEqual([]);
  });

  it("waits for an attempt in flight, and erases once it failed on the key again", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const open = deferred<OpeningResult>();
    const attempt = guard.opening(() => open.promise, same);
    const { calls, steps } = recorder();
    const reset = guard.reset(steps);
    await Promise.resolve();
    expect(calls).toEqual([]);
    open.resolve("vault-unavailable");
    await attempt;
    expect(await reset).toBe("retrying");
    expect(calls).toEqual(["erase", "retry"]);
  });

  it("holds an attempt that starts during the erase until the erase has finished", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const erase = deferred<void>();
    const order: string[] = [];
    const { steps } = recorder({
      resetCache: async () => {
        order.push("erase started");
        await erase.promise;
        order.push("erase finished");
        return true;
      },
    });
    const reset = guard.reset(steps);
    const attempt = guard.opening(async () => {
      order.push("attempt");
      return "opened" as const;
    }, same);
    await Promise.resolve();
    expect(order).toEqual(["erase started"]);
    erase.resolve();
    expect(await reset).toBe("retrying");
    await attempt;
    expect(order).toEqual(["erase started", "erase finished", "attempt"]);
  });

  it("runs one erase for two confirmations", async () => {
    const guard = createLocalDataReset();
    await attempted(guard, "vault-unavailable");
    const { calls, steps } = recorder();
    const [first, second] = await Promise.all([guard.reset(steps), guard.reset(steps)]);
    expect([first, second]).toEqual(["retrying", "retrying"]);
    expect(calls).toEqual(["erase", "retry"]);
  });
});
