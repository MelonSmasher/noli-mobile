import { describe, expect, it } from "vite-plus/test";

import { decideFirstRunLaunch, launchShowsHomeOnly } from "./firstRunLaunch";

const fresh = {
  firstRunCompleted: false,
  hasMachines: false,
  sharesKnown: true,
  pendingShare: false,
} as const;

describe("the first run at launch", () => {
  it("opens on a fresh install", () => {
    expect(decideFirstRunLaunch(fresh)).toBe("show");
  });

  it("waits for the preferences, the machine list and the share inbox", () => {
    expect(decideFirstRunLaunch({ ...fresh, firstRunCompleted: null })).toBe("waiting");
    expect(decideFirstRunLaunch({ ...fresh, hasMachines: null })).toBe("waiting");
    expect(decideFirstRunLaunch({ ...fresh, sharesKnown: false })).toBe("waiting");
  });

  it("never opens again once a first pairing completed, even with every machine forgotten", () => {
    expect(decideFirstRunLaunch({ ...fresh, firstRunCompleted: true })).toBe("done");
  });

  it("decides at once after a finished first run, without waiting for machines or shares", () => {
    expect(
      decideFirstRunLaunch({
        firstRunCompleted: true,
        hasMachines: null,
        sharesKnown: false,
        pendingShare: false,
      }),
    ).toBe("done");
  });

  it("marks an install that already has paired machines as done", () => {
    expect(decideFirstRunLaunch({ ...fresh, hasMachines: true })).toBe("paired");
  });

  it("stays out of the way when the stored machines can't be read", () => {
    expect(decideFirstRunLaunch({ ...fresh, hasMachines: "failed" })).toBe("done");
  });

  it("lets a waiting share open first, and opens on the next launch without one", () => {
    // The share opens as a new-task draft, whose empty state leads to the pairing sheet; nothing
    // marks the first run done, so it is still there next time.
    expect(decideFirstRunLaunch({ ...fresh, pendingShare: true })).toBe("share");
    expect(decideFirstRunLaunch({ ...fresh, pendingShare: false })).toBe("show");
  });

  it("keeps a route a link or notification chose", () => {
    expect(launchShowsHomeOnly([{ name: "Home" }])).toBe(true);
    expect(launchShowsHomeOnly([{ name: "Home" }, { name: "Thread" }])).toBe(false);
    expect(launchShowsHomeOnly([{ name: "Settings" }])).toBe(false);
    expect(launchShowsHomeOnly(undefined)).toBe(false);
  });
});
