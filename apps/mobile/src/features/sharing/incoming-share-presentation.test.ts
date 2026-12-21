import { describe, expect, it } from "@effect/vitest";

import {
  EMPTY_INCOMING_SHARE_PRESENTATION_STATE,
  holdsIncomingShares,
  transitionIncomingSharePresentation,
} from "./incoming-share-presentation";

describe("incoming share presentation", () => {
  it("holds a share while the first run is open, and presents it once it's gone", () => {
    expect(holdsIncomingShares([{ name: "Home" }, { name: "FirstRun" }])).toBe(true);
    expect(holdsIncomingShares([{ name: "Home" }, { name: "Thread" }])).toBe(false);
  });

  it("does not reopen a dismissed share when refresh returns a new object for the same id", () => {
    const presented = transitionIncomingSharePresentation(EMPTY_INCOMING_SHARE_PRESENTATION_STATE, {
      isShareSheetPresented: false,
      pendingShareId: "share-1",
    });
    expect(presented.shareIdToPresent).toBe("share-1");

    const whilePresented = transitionIncomingSharePresentation(presented.state, {
      isShareSheetPresented: true,
      pendingShareId: "share-1",
    });
    expect(whilePresented).toEqual({ state: presented.state, shareIdToPresent: null });

    const dismissed = transitionIncomingSharePresentation(whilePresented.state, {
      isShareSheetPresented: false,
      pendingShareId: "share-1",
    });
    expect(dismissed.state.dismissedShareId).toBe("share-1");

    expect(
      transitionIncomingSharePresentation(dismissed.state, {
        isShareSheetPresented: false,
        pendingShareId: "share-1",
      }),
    ).toEqual({ state: dismissed.state, shareIdToPresent: null });
  });
});
