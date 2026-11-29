import { act, renderHook } from "@testing-library/react-native";
import type { GestureResponderEvent } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

import { GLIDE_END_MS, TAP_MS, TAP_SLOP, useTapDismissesKeyboard } from "./keyboard-dismiss";

const isVisible = KeyboardController.isVisible as jest.Mock;
const dismiss = KeyboardController.dismiss as jest.Mock;

function touch(x: number, y: number, t: number, fingers = 1): GestureResponderEvent {
  return {
    nativeEvent: { pageX: x, pageY: y, timestamp: t, touches: Array.from({ length: fingers }) },
  } as unknown as GestureResponderEvent;
}

async function press(from: GestureResponderEvent, to: GestureResponderEvent) {
  const { result } = await renderHook(() => useTapDismissesKeyboard());
  await act(() => {
    result.current.onTouchStart(from);
    result.current.onTouchEnd(to);
  });
}

beforeEach(() => {
  dismiss.mockClear();
  isVisible.mockReturnValue(true);
});

afterAll(() => isVisible.mockReturnValue(false));

describe("tapping the timeline", () => {
  it("puts the keyboard away on a tap", async () => {
    await press(touch(100, 300, 0), touch(103, 302, 120));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("leaves it up for a scroll, a long press or a pinch", async () => {
    await press(touch(100, 300, 0), touch(100, 300 + TAP_SLOP + 1, 80));
    await press(touch(100, 300, 0), touch(100, 300, TAP_MS + 1));
    await press(touch(100, 300, 0, 2), touch(100, 300, 50));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("does nothing while the keyboard is down", async () => {
    isVisible.mockReturnValue(false);
    await press(touch(100, 300, 0), touch(100, 300, 50));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("only stops a gliding timeline, then the next tap dismisses", async () => {
    const { result } = await renderHook(() => useTapDismissesKeyboard());
    const tap = () => {
      result.current.onTouchStart(touch(100, 300, 0));
      result.current.onTouchEnd(touch(100, 300, 60));
    };
    await act(() => {
      // A fling: the finger lifts, then the list glides on.
      result.current.onTouchStart(touch(100, 500, 0));
      result.current.momentumBegan();
      result.current.onTouchEnd(touch(100, 200, 90));
      // The stopping tap; iOS reports no momentum end when a touch halts it.
      tap();
    });
    expect(dismiss).not.toHaveBeenCalled();
    await act(tap);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  describe("after the glide ends", () => {
    let now = 1_000;
    beforeEach(() => {
      jest.spyOn(performance, "now").mockImplementation(() => now);
    });
    afterEach(() => jest.restoreAllMocks());

    async function endGlideThenTap(gap: number) {
      const { result } = await renderHook(() => useTapDismissesKeyboard());
      await act(() => {
        result.current.momentumBegan();
        result.current.momentumEnded();
        now += gap;
        result.current.onTouchStart(touch(100, 300, 0));
        result.current.onTouchEnd(touch(100, 300, 60));
      });
    }

    it("keeps it up for the bounce's touch, reported just after the momentum end", async () => {
      await endGlideThenTap(GLIDE_END_MS - 1);
      expect(dismiss).not.toHaveBeenCalled();
    });

    it("dismisses on a later tap", async () => {
      await endGlideThenTap(GLIDE_END_MS);
      expect(dismiss).toHaveBeenCalledTimes(1);
    });
  });
});
