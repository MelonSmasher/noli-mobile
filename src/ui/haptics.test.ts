import * as Haptics from "expo-haptics";
import type * as HapticsModule from "expo-haptics";

import { HAPTIC_MAP, STREAMING_TICK_MS, StreamingHaptics, playHaptic } from "./haptics";

jest.mock("expo-haptics", () => ({
  ...jest.requireActual<typeof HapticsModule>("expo-haptics"),
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
}));

const { Light, Medium } = Haptics.ImpactFeedbackStyle;
const { Success, Error: Failure } = Haptics.NotificationFeedbackType;

/**
 * The mapping the app specifies (following T3 Code): light impact on
 * selection, list actions and copy; medium impact when a full swipe arms and
 * on long-press menus; success/error notifications for git actions,
 * copy-context and pairing/QR; selection ticks while assistant text streams;
 * medium as dictation's microphone opens, light as it closes.
 */
const T3_MAPPING: [keyof typeof HAPTIC_MAP, "impact" | "notification" | "selection", unknown][] = [
  ["selection", "impact", Light],
  ["listAction", "impact", Light],
  ["copy", "impact", Light],
  ["swipeArmed", "impact", Medium],
  ["longPressMenu", "impact", Medium],
  ["gitActionSucceeded", "notification", Success],
  ["gitActionFailed", "notification", Failure],
  ["copyContextSucceeded", "notification", Success],
  ["copyContextFailed", "notification", Failure],
  ["pairingSucceeded", "notification", Success],
  ["pairingFailed", "notification", Failure],
  ["qrInvalid", "notification", Failure],
  ["dictationStart", "impact", Medium],
  ["dictationStop", "impact", Light],
  ["streamingTick", "selection", undefined],
];

beforeEach(() => jest.clearAllMocks());

describe("haptics map", () => {
  it("covers exactly the specified moments", () => {
    expect(Object.keys(HAPTIC_MAP).sort()).toEqual(T3_MAPPING.map(([m]) => m).sort());
  });

  it.each(T3_MAPPING)("%s plays %s %s", (moment, kind, value) => {
    playHaptic(moment);
    const calls = {
      impact: jest.mocked(Haptics.impactAsync).mock.calls,
      notification: jest.mocked(Haptics.notificationAsync).mock.calls,
      selection: jest.mocked(Haptics.selectionAsync).mock.calls,
    };
    expect(calls[kind]).toEqual([kind === "selection" ? [] : [value]]);
    for (const other of ["impact", "notification", "selection"] as const) {
      if (other !== kind) expect(calls[other]).toHaveLength(0);
    }
  });

  it("swallows a rejected haptic (no haptic engine) instead of surfacing it", async () => {
    jest.mocked(Haptics.impactAsync).mockRejectedValueOnce(new Error("no engine"));
    expect(() => playHaptic("copy")).not.toThrow();
    await Promise.resolve();
  });
});

describe("StreamingHaptics", () => {
  it("stays silent when a thread is first observed mid-stream", () => {
    const s = new StreamingHaptics();
    expect(s.observe("t1", { id: "m1", textLength: 10 }, 0)).toBe(false);
  });

  it("ticks at once for a new stream, then throttles growth to one tick per interval", () => {
    const s = new StreamingHaptics();
    s.observe("t1", null, 0);
    expect(s.observe("t1", { id: "m1", textLength: 1 }, 1000)).toBe(true);
    expect(s.observe("t1", { id: "m1", textLength: 5 }, 1000 + STREAMING_TICK_MS - 1)).toBe(false);
    expect(s.observe("t1", { id: "m1", textLength: 9 }, 1000 + STREAMING_TICK_MS)).toBe(true);
  });

  it("does not tick when the text did not grow", () => {
    const s = new StreamingHaptics();
    s.observe("t1", null, 0);
    s.observe("t1", { id: "m1", textLength: 4 }, 0);
    expect(s.observe("t1", { id: "m1", textLength: 4 }, 10_000)).toBe(false);
  });

  it("ticks for a second message even inside the throttle window", () => {
    const s = new StreamingHaptics();
    s.observe("t1", null, 0);
    s.observe("t1", { id: "m1", textLength: 4 }, 100);
    expect(s.observe("t1", { id: "m2", textLength: 1 }, 150)).toBe(true);
  });

  it("re-hydrates silently when switching threads", () => {
    const s = new StreamingHaptics();
    s.observe("t1", null, 0);
    s.observe("t1", { id: "m1", textLength: 1 }, 0);
    expect(s.observe("t2", { id: "m9", textLength: 50 }, 5000)).toBe(false);
    expect(s.observe("t2", { id: "m9", textLength: 60 }, 6000)).toBe(true);
  });
});
