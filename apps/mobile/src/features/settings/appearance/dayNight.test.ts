import { daylightAt } from "@noli/shared/daylight";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveMobileThemeAppearance, type MobileThemeMode } from "../../../lib/mobileTheme";
import {
  formatDaylightClock,
  makeDaylightAtom,
  makeDaylightDarkAtom,
  msUntilDaylightChange,
  type DaylightClock,
} from "./dayNight";

/** Berlin, midsummer: 20:00 local is daylight, 23:30 local is night. */
const BERLIN = "Europe/Berlin";
const EVENING = new Date("2026-06-21T18:00:00Z");
const NIGHT = new Date("2026-06-21T21:30:00Z");
const HOUR = 60 * 60_000;

describe("msUntilDaylightChange", () => {
  it("re-checks at local midnight, where a polar day can end minutes later", () => {
    const zone = "Arctic/Longyearbyen";
    // 23:59 local (UTC+2) on 24 August 2026: polar day today, a sunset at about 00:24 tomorrow.
    const now = new Date("2026-08-24T21:59:00Z");
    const daylight = daylightAt(now, zone);
    expect(daylight.polar).toBe("day");
    expect(msUntilDaylightChange(daylight, now, zone)).toBe(61_000);
  });

  it("waits at most an hour, plus a second past the boundary", () => {
    // Sunset in Berlin on 21 June is about 21:33 local, over an hour after 20:00.
    expect(msUntilDaylightChange(daylightAt(EVENING, BERLIN), EVENING, BERLIN)).toBe(HOUR + 1000);
  });

  it("waits until the next sunset when it is within the hour", () => {
    const now = new Date("2026-06-21T19:00:00Z");
    const daylight = daylightAt(now, BERLIN);
    const wait = msUntilDaylightChange(daylight, now, BERLIN);
    expect(wait).toBeLessThan(HOUR);
    expect(wait).toBe(Math.ceil((daylight.sunset - 21 * 60) * 60_000) + 1000);
  });

  it("re-checks at midnight on the way to the next sunrise", () => {
    // 23:30 in a zone with no reference point uses the 06:00 to 18:00 fallback; midnight comes first.
    const now = new Date("2026-06-21T23:30:00Z");
    const daylight = daylightAt(now, "UTC");
    expect(daylight.basis).toBe("fallback");
    expect(msUntilDaylightChange(daylight, now, "UTC")).toBe(30 * 60_000 + 1000);
    const dawn = new Date("2026-06-22T05:30:00Z");
    expect(msUntilDaylightChange(daylightAt(dawn, "UTC"), dawn, "UTC")).toBe(30 * 60_000 + 1000);
  });

  it("re-checks hourly through polar day and polar night", () => {
    const summer = new Date("2026-06-21T12:00:00Z");
    const winter = new Date("2026-12-21T12:00:00Z");
    const longyearbyen = "Arctic/Longyearbyen";
    expect(daylightAt(summer, longyearbyen).polar).toBe("day");
    expect(daylightAt(winter, longyearbyen).polar).toBe("night");
    expect(msUntilDaylightChange(daylightAt(summer, longyearbyen), summer, longyearbyen)).toBe(
      HOUR + 1000,
    );
    expect(msUntilDaylightChange(daylightAt(winter, longyearbyen), winter, longyearbyen)).toBe(
      HOUR + 1000,
    );
  });

  it("waits the full hour when the clock gave no time, never firing at once", () => {
    const now = new Date("2026-06-21T12:00:00Z");
    const unread = { ...daylightAt(now, "UTC"), sunrise: Number.NaN, sunset: Number.NaN };
    expect(msUntilDaylightChange(unread, now, "UTC")).toBe(HOUR + 1000);
  });
});

describe("formatDaylightClock", () => {
  it("writes a local minute as a time of day for the locale", () => {
    expect(formatDaylightClock(6 * 60 + 12.7, "en-GB")).toMatch(/^0?6:12$/u);
    expect(formatDaylightClock(19 * 60 + 48, "en-US")).toMatch(/^7:48\sPM$/u);
  });

  it("follows the system's 24-hour setting over the locale's, as message timestamps do", () => {
    expect(formatDaylightClock(19 * 60 + 48, "en-US", true)).toMatch(/^19:48$/u);
    expect(formatDaylightClock(6 * 60 + 12, "en-GB", false)).toMatch(/^0?6:12\s?am$/iu);
  });

  it("shows a gap for a minute the clock could not read", () => {
    expect(formatDaylightClock(Number.NaN, "en-US")).toBe("--:--");
    expect(formatDaylightClock(Number.POSITIVE_INFINITY, "en-US")).toBe("--:--");
  });
});

function makeRegistry() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => undefined;
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  return { registry, flush };
}

/** The provider's wiring: a mode, the daylight atom, and the appearance they resolve to. */
function dayNight(initialMode: MobileThemeMode, clock: DaylightClock) {
  const foreground = new Set<() => void>();
  const mode = Atom.make<MobileThemeMode>(initialMode);
  const daylight = makeDaylightAtom({
    mode,
    clock,
    subscribeForeground: (onForeground) => {
      foreground.add(onForeground);
      return () => foreground.delete(onForeground);
    },
  });
  const dark = makeDaylightDarkAtom(daylight);
  const appearance = Atom.make((get) =>
    resolveMobileThemeAppearance(get(mode), "light", get(dark)),
  );
  const { registry, flush } = makeRegistry();
  const unmount = registry.mount(appearance);
  let darkNotices = 0;
  const unsubscribe = registry.subscribe(dark, () => {
    darkNotices += 1;
  });
  return {
    /** How often the provider's appearance input changed. */
    darkNotices: () => darkNotices,
    appearance: () => registry.get(appearance),
    daylight: () => registry.get(daylight),
    setMode: (next: MobileThemeMode) => {
      registry.set(mode, next);
      flush();
    },
    foreground: () => {
      for (const listener of foreground) listener();
    },
    foregroundListeners: () => foreground.size,
    unmount: () => {
      unsubscribe();
      unmount();
      flush();
    },
  };
}

describe("Day and night", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: EVENING });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const fakeClock = (timeZone = () => BERLIN): DaylightClock => ({
    // The fake timers' time, which they advance.
    now: () => vi.getMockedSystemTime() ?? EVENING,
    timeZone,
  });

  it("is light by day and turns dark at sunset from its timer", () => {
    const view = dayNight("day-night", fakeClock());
    expect(view.appearance()).toBe("light");
    const sunset = view.daylight()!.sunset;
    // 20:00 local: the hourly re-check at 21:00 is still day.
    vi.advanceTimersByTime(HOUR + 1000);
    expect(view.appearance()).toBe("light");
    // The next timer is set one second past sunset.
    const untilSunset = Math.ceil((sunset - (21 * 60 + 1 / 60)) * 60_000) + 1000;
    vi.advanceTimersByTime(untilSunset - 2000);
    expect(view.appearance()).toBe("light");
    vi.advanceTimersByTime(2000);
    expect(view.appearance()).toBe("dark");
    expect(view.daylight()!.dark).toBe(true);
    view.unmount();
  });

  it("tells the appearance only at sunrise and sunset, not when a new day's times arrive", () => {
    const view = dayNight("day-night", fakeClock());
    const evening = view.daylight()!;
    // Past sunset, through local midnight (new sunrise and sunset), to just before sunrise.
    vi.advanceTimersByTime(3 * HOUR);
    expect(view.appearance()).toBe("dark");
    expect(view.darkNotices()).toBe(1);
    vi.advanceTimersByTime(4 * HOUR);
    expect(view.daylight()!.sunrise).not.toBe(evening.sunrise);
    expect(view.darkNotices()).toBe(1);
    // Sunrise.
    vi.advanceTimersByTime(4 * HOUR);
    expect(view.appearance()).toBe("light");
    expect(view.darkNotices()).toBe(2);
    view.setMode("light");
    expect(view.darkNotices()).toBe(3);
    view.unmount();
  });

  it("re-checks when the app returns to the foreground", () => {
    let now = EVENING;
    const view = dayNight("day-night", { now: () => now, timeZone: () => BERLIN });
    expect(view.appearance()).toBe("light");
    // The phone slept past sunset; its timers did not run.
    now = NIGHT;
    expect(view.appearance()).toBe("light");
    view.foreground();
    expect(view.appearance()).toBe("dark");
    view.unmount();
  });

  it("follows a time zone change on return to the foreground", () => {
    let zone = BERLIN;
    const view = dayNight(
      "day-night",
      fakeClock(() => zone),
    );
    expect(view.appearance()).toBe("light");
    // 18:00 UTC is 03:00 in Tokyo.
    zone = "Asia/Tokyo";
    view.foreground();
    expect(view.appearance()).toBe("dark");
    expect(view.daylight()!.timeZone).toBe("Asia/Tokyo");
    view.unmount();
  });

  it("runs no timer or listener outside Day and night, and reads the clock when chosen", () => {
    const view = dayNight("light", fakeClock());
    expect(view.daylight()).toBeNull();
    expect(view.foregroundListeners()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    // Past sunset in Light mode, then Day and night is chosen.
    vi.advanceTimersByTime(3 * HOUR);
    view.setMode("day-night");
    expect(view.appearance()).toBe("dark");
    expect(view.foregroundListeners()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    view.setMode("dark");
    expect(view.daylight()).toBeNull();
    expect(view.foregroundListeners()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    view.unmount();
  });
});
