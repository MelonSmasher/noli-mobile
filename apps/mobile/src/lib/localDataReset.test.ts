import { describe, expect, it } from "vite-plus/test";

import { resetThenRetry } from "./localDataReset";

const steps = (over: Partial<Parameters<typeof resetThenRetry>[0]> = {}) => {
  const calls: string[] = [];
  return {
    calls,
    steps: {
      resetCache: async () => {
        calls.push("reset");
      },
      gateStopped: () => false,
      retry: () => calls.push("retry"),
      warn: () => calls.push("warn"),
      ...over,
    },
  };
};

describe("resetting the local data when storage stays closed", () => {
  it("erases first, then has the running gate try again at once", async () => {
    const { calls, steps: run } = steps();
    expect(await resetThenRetry(run)).toBe("retrying");
    expect(calls).toEqual(["reset", "retry"]);
  });

  it("asks for a relaunch when the gate had stopped, and retries nothing", async () => {
    const { calls, steps: run } = steps({ gateStopped: () => true });
    expect(await resetThenRetry(run)).toBe("relaunch");
    expect(calls).toEqual(["reset"]);
  });

  it("says when the erase failed, and retries nothing", async () => {
    const { calls, steps: run } = steps({
      resetCache: async () => {
        throw new Error("ERR_CACHE_RESET");
      },
    });
    expect(await resetThenRetry(run)).toBe("failed");
    expect(calls).toEqual(["warn"]);
  });
});
