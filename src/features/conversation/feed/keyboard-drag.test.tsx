import { act, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { ANDROID_KEYBOARD_CONTROL_API, timelineKeyboard, useKeyboardDrag } from "./keyboard-drag";

describe("timelineKeyboard", () => {
  it("lets UIKit's interactive dismissal follow the finger on iOS", () => {
    expect(timelineKeyboard("ios", "18.1")).toEqual({
      dismissMode: "interactive",
      gestureArea: true,
    });
  });

  it("hands the keyboard to the gesture area from Android 11, so the list must not dismiss it", () => {
    for (const api of [ANDROID_KEYBOARD_CONTROL_API, 34, 36])
      expect(timelineKeyboard("android", api)).toEqual({ dismissMode: "none", gestureArea: true });
  });

  it("puts the keyboard away on a drag where nothing can move it with the finger", () => {
    for (const api of [26, ANDROID_KEYBOARD_CONTROL_API - 1])
      expect(timelineKeyboard("android", api)).toEqual({
        dismissMode: "on-drag",
        gestureArea: false,
      });
  });
});

function wrapper({ children }: { readonly children: ReactNode }) {
  return <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>{children}</SafeAreaProvider>;
}

describe("useKeyboardDrag", () => {
  it("takes the keyboard from the composer's top: its height less the safe area behind the keyboard", async () => {
    const { result } = await renderHook(() => useKeyboardDrag(), { wrapper });
    expect(result.current.drag).toEqual({ inputNativeID: result.current.inputNativeID, offset: 0 });
    await act(() => result.current.onComposerHeight(120));
    // The test device's bottom inset is 34 pt.
    expect(result.current.drag.offset).toBe(120 - SAFE_AREA_METRICS.insets.bottom);
    await act(() => result.current.onComposerHeight(20));
    expect(result.current.drag.offset).toBe(0);
  });

  it("gives each screen's composer its own editor id", async () => {
    const thread = await renderHook(() => useKeyboardDrag(), { wrapper });
    const child = await renderHook(() => useKeyboardDrag(), { wrapper });
    expect(thread.result.current.inputNativeID).not.toBe(child.result.current.inputNativeID);
  });
});
