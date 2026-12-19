import { describe, expect, it } from "vite-plus/test";

import { shareReturnTrigger } from "./share-return-trigger";

function setup() {
  let clock = 0;
  let refreshes = 0;
  const trigger = shareReturnTrigger(
    () => {
      refreshes += 1;
    },
    2_000,
    () => clock,
  );
  return {
    at: (ms: number) => {
      clock = ms;
      trigger();
    },
    refreshes: () => refreshes,
  };
}

describe("refreshing for a return to Noli", () => {
  it("refreshes once when the share link comes before the foreground", () => {
    const returns = setup();
    returns.at(60_000); // link
    returns.at(60_300); // foreground
    expect(returns.refreshes()).toBe(1);
  });

  it("refreshes once when the foreground comes before the share link", () => {
    const returns = setup();
    returns.at(60_000); // foreground
    returns.at(60_300); // link
    expect(returns.refreshes()).toBe(1);
  });

  it("leaves a return right after launch to the launch's own refresh", () => {
    const returns = setup();
    returns.at(500);
    expect(returns.refreshes()).toBe(0);
  });

  it("refreshes for each later return, measured from the last refresh", () => {
    const returns = setup();
    returns.at(60_000);
    returns.at(61_500); // the same return
    returns.at(62_100); // a new one: 2.1 s after the refresh
    expect(returns.refreshes()).toBe(2);
  });
});
