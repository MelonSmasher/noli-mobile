import { describe, expect, it, vi } from "vite-plus/test";

import { isStorageStuck, markStorageStuck, subscribeStorageStuck } from "./storageStuck";

describe("storage that stays closed for a launch", () => {
  it("tells the launch root once, so it can show the relaunch screen", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStorageStuck(listener);
    expect(isStorageStuck()).toBe(false);
    markStorageStuck();
    markStorageStuck();
    expect(isStorageStuck()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
