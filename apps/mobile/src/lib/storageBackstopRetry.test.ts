import { describe, expect, it } from "vite-plus/test";

import { protectWithRetry } from "./storageBackstopRetry";

describe("protectWithRetry", () => {
  it("protects once when the first attempt succeeds", async () => {
    const available = Promise.withResolvers<void>();
    let attempts = 0;
    protectWithRetry(
      () => {
        attempts += 1;
        return true;
      },
      () => available.promise,
    );
    available.resolve();
    await available.promise;
    expect(attempts).toBe(1);
  });

  it("tries again once protected data is readable when a locked launch refuses", async () => {
    const available = Promise.withResolvers<void>();
    const results = [false, true];
    let attempts = 0;
    protectWithRetry(
      () => results[attempts++] ?? true,
      () => available.promise,
    );
    expect(attempts).toBe(1);
    available.resolve();
    await available.promise;
    await Promise.resolve();
    expect(attempts).toBe(2);
  });
});
