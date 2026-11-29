import { act, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Text, type EmitterSubscription } from "react-native";

import { MOTION, motionPolicy, useReducedMotion } from "./motion";

describe("motion policy", () => {
  it("animates nothing on first mount", () => {
    expect(motionPolicy(false, false)).toEqual({
      layout: undefined,
      entering: undefined,
      exiting: undefined,
    });
  });

  it("uses layout transitions and fades once ready", () => {
    const policy = motionPolicy(true, false);
    expect(policy.layout).toBeDefined();
    expect(policy.entering).toBeDefined();
    expect(policy.exiting).toBeDefined();
  });

  it("drops layout transitions under reduced motion but keeps opacity fades", () => {
    const policy = motionPolicy(true, true);
    expect(policy.layout).toBeUndefined();
    expect(policy.entering).toBeDefined();
    expect(policy.exiting).toBeDefined();
  });

  it("keeps durations inside the specified ranges", () => {
    expect(MOTION.pressOpacity).toBe(0.7);
    for (const ms of [MOTION.fade.in, MOTION.fade.out]) {
      expect(ms).toBeGreaterThanOrEqual(120);
      expect(ms).toBeLessThanOrEqual(200);
    }
    expect(MOTION.layout).toBeGreaterThanOrEqual(180);
    expect(MOTION.layout).toBeLessThanOrEqual(250);
  });
});

describe("useReducedMotion", () => {
  function Probe() {
    return <Text testID="reduced">{String(useReducedMotion())}</Text>;
  }

  it("reads the OS setting and follows changes", async () => {
    let listener: ((value: boolean) => void) | undefined;
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation((event, handler) => {
      if (event === "reduceMotionChanged") listener = handler as (value: boolean) => void;
      // Only remove() is called on the subscription.
      return { remove: jest.fn() } as unknown as EmitterSubscription;
    });

    await render(<Probe />);
    expect(await screen.findByText("true")).toBeOnTheScreen();
    await act(async () => listener?.(false));
    expect(screen.getByTestId("reduced")).toHaveTextContent("false");
  });
});
