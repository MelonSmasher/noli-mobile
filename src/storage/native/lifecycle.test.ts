import { AppState } from "react-native";

import { appStateLifecycle } from "./lifecycle";

describe("appStateLifecycle", () => {
  it("reports leaving the foreground for background and inactive, and coming back for active", () => {
    const listeners: ((state: string) => void)[] = [];
    const remove = jest.fn();
    jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
      listeners.push(listener as (state: string) => void);
      return { remove };
    });
    const seen: boolean[] = [];
    const unsubscribe = appStateLifecycle.subscribe((active) => seen.push(active));
    listeners[0]!("background");
    listeners[0]!("active");
    listeners[0]!("inactive");
    expect(seen).toEqual([false, true, false]);
    unsubscribe();
    expect(remove).toHaveBeenCalled();
  });
});
