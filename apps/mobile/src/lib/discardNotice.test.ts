import { describe, expect, it, vi } from "vite-plus/test";

import { presentDiscardNotice } from "./discardNotice";

describe("the discard notice", () => {
  it("acknowledges the discard only once the user dismisses the notice, and once", async () => {
    let dismiss!: () => void;
    const acknowledge = vi.fn(async () => true);
    const warn = vi.fn();
    presentDiscardNotice({ show: (dismissed) => (dismiss = dismissed), acknowledge, warn });
    // Shown, not yet dismissed: a kill now leaves the note for the next launch.
    expect(acknowledge).not.toHaveBeenCalled();

    dismiss();
    dismiss();
    await Promise.resolve();
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns when the note stays or the acknowledgement fails", async () => {
    const warn = vi.fn();
    presentDiscardNotice({
      show: (dismissed) => dismissed(),
      acknowledge: async () => false,
      warn,
    });
    presentDiscardNotice({
      show: (dismissed) => dismissed(),
      acknowledge: async () => {
        throw new Error("no vault");
      },
      warn,
    });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      "[storage] the discard note stayed; the notice shows again next launch",
      "[storage] could not acknowledge the discard notice",
    ]);
  });
});
