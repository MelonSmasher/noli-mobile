import { act, render } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { AppDataContext, type AppData, type DataStatus } from "../../data";
import { Observable } from "../../data/observable";
import { onProtectedDataAvailable } from "./unlock";
import { ProtectedStorageRecovery } from "./ProtectedStorageRecovery";

jest.mock("./unlock", () => ({ onProtectedDataAvailable: jest.fn() }));

const clock = {
  now: () => 0,
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  frame: () => undefined,
};

let unlock: (() => void) | null;
let foreground: ((state: AppStateStatus) => void) | null;
const removed = { unlock: 0, foreground: 0 };

beforeEach(() => {
  unlock = null;
  foreground = null;
  removed.unlock = 0;
  removed.foreground = 0;
  jest.mocked(onProtectedDataAvailable).mockClear();
  jest.mocked(onProtectedDataAvailable).mockImplementation((listener) => {
    unlock = listener;
    return { remove: () => void removed.unlock++ };
  });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    foreground = listener;
    return { remove: () => void removed.foreground++ };
  });
});

afterEach(() => jest.restoreAllMocks());

async function mount(state: DataStatus["state"]) {
  const status = new Observable<DataStatus>({ state, discarded: null, error: null }, clock);
  const retryOpen = jest.fn(async () => undefined);
  // The component reads only `status` and `retryOpen`.
  const data = { status, retryOpen } as unknown as AppData;
  const view = await render(
    <AppDataContext.Provider value={data}>
      <ProtectedStorageRecovery />
    </AppDataContext.Provider>,
  );
  return { status, retryOpen, view };
}

describe("ProtectedStorageRecovery", () => {
  it("retries a locked store when the device is unlocked or the app comes forward", async () => {
    const { retryOpen } = await mount("locked");
    await act(async () => {
      unlock?.();
      foreground?.("background");
      foreground?.("active");
    });
    expect(retryOpen).toHaveBeenCalledTimes(2);
  });

  it("stops listening once the store is ready", async () => {
    const { status } = await mount("unavailable");
    await act(async () => {
      status.set({ state: "ready", discarded: null, error: null });
      status.publish();
    });
    expect(removed).toEqual({ unlock: 1, foreground: 1 });
  });

  it.each(["ready", "opening", "failed"] as const)("does not listen while %s", async (state) => {
    const { retryOpen } = await mount(state);
    expect(onProtectedDataAvailable).not.toHaveBeenCalled();
    expect(unlock).toBeNull();
    expect(retryOpen).not.toHaveBeenCalled();
  });
});
