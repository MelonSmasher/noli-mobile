import { describe, expect, it } from "@effect/vitest";

import { afterWipe } from "./after-wipe";

describe("the node's start after the 0.1.x wipe", () => {
  it("does not open the node until the wipe is done", async () => {
    let wiped: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (wiped = resolve));
    let starts = 0;
    const start = afterWipe(
      () => done,
      async () => {
        starts += 1;
        return { forwardedDial: true };
      },
    );
    const started = start();
    await Promise.resolve();
    await Promise.resolve();
    expect(starts).toBe(0);
    wiped();
    await expect(started).resolves.toEqual({ forwardedDial: true });
    expect(starts).toBe(1);
  });
});
