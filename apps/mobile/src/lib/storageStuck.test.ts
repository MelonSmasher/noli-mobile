import { describe, expect, it, vi } from "vite-plus/test";

import {
  isStorageStuck,
  markStorageStuck,
  storageStuckFailures,
  subscribeStorageStuck,
} from "./storageStuck";

describe("storage that stays closed for a launch", () => {
  it("tells the launch root, and counts each failure so a screen can tell a new one apart", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStorageStuck(listener);
    expect(isStorageStuck()).toBe(false);
    expect(storageStuckFailures()).toBe(0);
    markStorageStuck();
    markStorageStuck();
    expect(isStorageStuck()).toBe(true);
    expect(storageStuckFailures()).toBe(2);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});
