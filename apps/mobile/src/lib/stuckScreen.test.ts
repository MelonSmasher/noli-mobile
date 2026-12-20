import { describe, expect, it } from "vite-plus/test";

import { resetConfirmation, stuckScreenState } from "./stuckScreen";

describe("the screen shown when storage stays closed", () => {
  it("offers the reset until one has succeeded, and says what happened", () => {
    expect(stuckScreenState(null, true)).toEqual({ offersReset: true, note: null });
    expect(stuckScreenState("failed", true)).toEqual({
      offersReset: true,
      note: "Noli couldn’t reset its data. Close Noli and open it again.",
    });
    expect(stuckScreenState("relaunch", true)).toEqual({
      offersReset: false,
      note: "Noli reset its data. Close Noli and open it again to continue.",
    });
    expect(stuckScreenState("retrying", true)).toEqual({
      offersReset: false,
      note: "Noli reset its data and is opening it again.",
    });
  });

  it("offers no reset where storage stays closed for a reason other than the vault's key", () => {
    expect(stuckScreenState(null, false)).toEqual({ offersReset: false, note: null });
    expect(stuckScreenState("failed", false).offersReset).toBe(false);
    expect(stuckScreenState("declined", true)).toEqual({
      offersReset: false,
      note: "Noli can still read its data, so nothing was erased. Close Noli and open it again.",
    });
  });

  it("says what the reset erases, what it keeps, and that the machines aren't touched", () => {
    expect(resetConfirmation().body).toContain(
      "cached chats, unsent drafts and messages, and settings",
    );
    expect(resetConfirmation().body).toContain(
      "Paired machines and this device’s Mesh identity are kept",
    );
    expect(resetConfirmation().body).toContain("nothing on your machines is affected");
  });
});
