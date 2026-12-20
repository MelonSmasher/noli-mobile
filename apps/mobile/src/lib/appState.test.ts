import { describe, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  enabled: false,
  listeners: new Set<(enabled: boolean) => void>(),
  appState: new Set<(state: string) => void>(),
  currentState: "active",
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return native.currentState;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      native.appState.add(listener);
      return { remove: () => native.appState.delete(listener) };
    },
  },
  AccessibilityInfo: {
    addEventListener: (_event: string, listener: (enabled: boolean) => void) => {
      native.listeners.add(listener);
      return { remove: () => native.listeners.delete(listener) };
    },
    isReduceMotionEnabled: () => Promise.resolve(native.enabled),
  },
}));

import { readReduceMotionEnabled, subscribeAppReturn, subscribeReduceMotion } from "./appState";

describe("returns from the background", () => {
  it("counts a return from the background, not a passing inactive state", () => {
    const onReturn = vi.fn();
    const unsubscribe = subscribeAppReturn(onReturn);
    const change = (state: string) => {
      for (const listener of native.appState) listener(state);
    };
    // Control Center, a Face ID sheet or the app switcher, while Noli stays in front.
    change("inactive");
    change("active");
    expect(onReturn).not.toHaveBeenCalled();
    // Away to another app and back (iOS goes through inactive on the way out).
    change("inactive");
    change("background");
    change("active");
    expect(onReturn).toHaveBeenCalledTimes(1);
    change("background");
    change("active");
    expect(onReturn).toHaveBeenCalledTimes(2);
    unsubscribe();
    change("background");
    change("active");
    expect(onReturn).toHaveBeenCalledTimes(2);
  });

  it("counts a return when it starts listening in the background", () => {
    native.currentState = "background";
    const onReturn = vi.fn();
    const unsubscribe = subscribeAppReturn(onReturn);
    try {
      for (const listener of native.appState) listener("active");
      expect(onReturn).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      native.currentState = "active";
    }
  });
});

describe("reduce motion store", () => {
  it("reads as reduced until the native seed lands", async () => {
    native.enabled = false;
    const unsubscribe = subscribeReduceMotion(() => undefined);
    expect(readReduceMotionEnabled()).toBe(true);
    await Promise.resolve();
    expect(readReduceMotionEnabled()).toBe(false);
    unsubscribe();
  });

  it("keeps the value current between observers without notifying again", async () => {
    // Seeded by the first test; a later observer starts from the known value.
    const onChange = vi.fn();
    subscribeReduceMotion(onChange)();
    expect(readReduceMotionEnabled()).toBe(false);

    // Changed while nobody listened: the native listener still reports it.
    for (const listener of native.listeners) listener(true);
    const unsubscribe = subscribeReduceMotion(onChange);
    expect(readReduceMotionEnabled()).toBe(true);
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();
    unsubscribe();
  });
});
