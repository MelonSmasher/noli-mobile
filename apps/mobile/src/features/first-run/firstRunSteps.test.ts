import { describe, expect, it } from "vite-plus/test";

import { FIRST_RUN_STEPS, railIndex, railLit } from "./firstRunSteps";

describe("the first run's step rail", () => {
  it("follows the pairing flow through section 7's steps", () => {
    expect(railIndex("node", 0)).toBe(1);
    expect(railIndex("pick", 1)).toBe(2);
    expect(FIRST_RUN_STEPS[railIndex("approve", 2)]).toBe("approve");
    expect(FIRST_RUN_STEPS[railIndex("confirm", 4)]).toBe("confirm");
  });

  it("stays put when a pairing ends, and passes the last step once it is done", () => {
    expect(railIndex("ended", 5)).toBe(5);
    expect(railIndex("done", 5)).toBe(FIRST_RUN_STEPS.length);
  });

  it("lights comparing and approving together while the machine approves", () => {
    expect(railLit(railIndex("approve", 2)).map((index) => FIRST_RUN_STEPS[index])).toEqual([
      "compare",
      "approve",
    ]);
    expect(railLit(railIndex("pick", 1))).toEqual([2]);
  });
});
