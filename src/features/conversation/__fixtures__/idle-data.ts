import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { AppData } from "../../../data";
import { FacadeDouble } from "../../../data/testing/facade-double";

/**
 * A data layer that was never started: no store, no machines, no pairings.
 * Screens under it show the real "not paired" state, as on a phone that has
 * paired nothing yet. For route and navigation tests.
 */
export function idleAppData(): AppData {
  return new AppData({
    client: createFacadeClient(new FacadeDouble().native),
    status: { latest: () => null, subscribe: () => () => undefined },
    openStorage: () => Promise.reject(new Error("idle test data has no store")),
    randomBytes: (count) => new Uint8Array(count),
  });
}
