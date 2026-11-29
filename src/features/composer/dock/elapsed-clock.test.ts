import { AppState } from "react-native";

import { ElapsedClock } from "./elapsed-clock";

// The shared elapsed clock keeps one timeout and one AppState listener only
// while someone is waiting on it.

const listeners = () => {
  const add = AppState.addEventListener as jest.Mock;
  const added = add.mock.results.slice(baseline);
  return added.filter((result) => {
    const remove = (result.value as { remove: jest.Mock }).remove;
    return remove.mock.calls.length === 0;
  }).length;
};
let baseline = 0;

beforeEach(() => {
  jest.useFakeTimers();
  baseline = (AppState.addEventListener as jest.Mock).mock.results.length;
});
afterEach(() => jest.useRealTimers());

describe("ElapsedClock", () => {
  it("drops its listener when a last one-shot request fires and is then cancelled", () => {
    const clock = new ElapsedClock();
    const deadline = {};
    const woken = jest.fn();
    clock.wakeIn(deadline, 5_000, woken);
    expect(clock.listening).toBe(true);
    expect(listeners()).toBe(1);
    jest.advanceTimersByTime(5_000);
    expect(woken).toHaveBeenCalledTimes(1);
    // Nobody is waiting once it fired: no timer, no listener.
    expect(clock.size).toBe(0);
    expect(clock.armed).toBe(false);
    expect(clock.listening).toBe(false);
    // The banner's cleanup cancels the request that already fired.
    clock.cancel(deadline);
    expect(clock.listening).toBe(false);
    expect(listeners()).toBe(0);
  });

  it("drops its listener after catching up in the foreground with nobody rescheduling", () => {
    const clock = new ElapsedClock();
    const text = {};
    const woken = jest.fn();
    clock.wakeIn(text, 1_000, woken);
    const change = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)![1] as (
      state: string,
    ) => void;
    change("background");
    expect(clock.armed).toBe(false);
    change("active");
    expect(woken).toHaveBeenCalledTimes(1);
    expect(clock.listening).toBe(false);
    expect(listeners()).toBe(0);
  });

  it("keeps one listener and one timeout for several requests, and none after the last cancel", () => {
    const clock = new ElapsedClock();
    const [a, b] = [{}, {}];
    clock.wakeIn(a, 1_000, () => undefined);
    clock.wakeIn(b, 60_000, () => undefined);
    expect(listeners()).toBe(1);
    expect(clock.armed).toBe(true);
    clock.cancel(a);
    expect(clock.listening).toBe(true);
    clock.cancel(b);
    expect(clock.armed).toBe(false);
    expect(listeners()).toBe(0);
  });
});
