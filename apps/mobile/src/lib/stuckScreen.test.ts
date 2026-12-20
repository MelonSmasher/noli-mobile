import { describe, expect, it } from "vite-plus/test";

import { resetConfirmation, stuckScreenState } from "./stuckScreen";

describe("the screen shown when storage stays closed", () => {
  it("offers the reset until one has succeeded, and says what happened", () => {
    expect(stuckScreenState(null)).toEqual({ offersReset: true, note: null });
    expect(stuckScreenState("failed")).toEqual({
      offersReset: true,
      note: "Noli couldn’t reset its data. Close Noli and open it again.",
    });
    expect(stuckScreenState("relaunch")).toEqual({
      offersReset: false,
      note: "Noli reset its data. Close Noli and open it again to continue.",
    });
    expect(stuckScreenState("retrying")).toEqual({
      offersReset: false,
      note: "Noli reset its data and is opening it again.",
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
