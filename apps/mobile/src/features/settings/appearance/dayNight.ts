import { daylightAt, type Daylight } from "@noli/shared/daylight";
import { Atom } from "effect/reactivity";

import type { MobileThemeMode } from "../../../lib/mobileTheme";

const MINUTE_MS = 60_000;
/** Day and night re-checks at least hourly, so a new date, DST or zone change is picked up. */
const MAX_WAIT_MINUTES = 60;

/** Where Day and night reads the time; tests fix both. */
export interface DaylightClock {
  readonly now: () => Date;
  readonly timeZone: () => string;
}

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
}

export const DEVICE_DAYLIGHT_CLOCK: DaylightClock = {
  now: () => new Date(),
  timeZone: deviceTimeZone,
};

/** The estimate for the device's time zone: reference points for zones, never a location. */
export type DaylightReading = Daylight & { readonly timeZone: string };

export function readDaylight(clock: DaylightClock, now = clock.now()): DaylightReading {
  const timeZone = clock.timeZone();
  return { ...daylightAt(now, timeZone), timeZone };
}

function sameReading(left: DaylightReading, right: DaylightReading): boolean {
  return (
    left.timeZone === right.timeZone &&
    left.dark === right.dark &&
    Object.is(left.sunrise, right.sunrise) &&
    Object.is(left.sunset, right.sunset) &&
    left.basis === right.basis &&
    left.polar === right.polar
  );
}

/** Minutes since local midnight in `timeZone`, as `daylightAt` reads the clock. */
function localMinute(now: Date, timeZone: string): number {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
        hourCycle: "h23",
      })
        .formatToParts(now)
        .map((part) => [part.type, Number(part.value)]),
    );
    return (parts.hour ?? 0) * 60 + (parts.minute ?? 0) + (parts.second ?? 0) / 60;
  } catch {
    return now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  }
}

/**
 * Milliseconds until the next sunrise or sunset (one second past it), capped at an hour and at
 * local midnight, where the next day's times (or the end of a polar day) take over.
 */
export function msUntilDaylightChange(daylight: Daylight, now: Date, timeZone: string): number {
  const minute = localMinute(now, timeZone);
  const untilMidnight = 1440 - minute;
  const until = (boundary: number) => (((boundary - minute) % 1440) + 1440) % 1440 || 1440;
  const wait = daylight.polar
    ? Math.min(MAX_WAIT_MINUTES, untilMidnight)
    : Math.min(until(daylight.sunrise), until(daylight.sunset), MAX_WAIT_MINUTES, untilMidnight);
  // A clock that read no hour (NaN) or hour 24 must not fire the timer at once, again and again.
  const safeWait = Number.isFinite(wait) && wait > 0 ? wait : MAX_WAIT_MINUTES;
  return Math.ceil(safeWait * MINUTE_MS) + 1000;
}

/**
 * A local minute after midnight (sunrise or sunset) as a time of day in `locale`, on the system's
 * 24-hour setting when known (as message timestamps are).
 */
export function formatDaylightClock(minute: number, locale: string, is24Hour?: boolean): string {
  // An engine whose Intl gave no hour leaves a non-finite minute: show a gap, never throw.
  if (!Number.isFinite(minute)) return "--:--";
  const hours = Math.floor(minute / 60) % 24;
  const minutes = Math.floor(minute % 60);
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    ...(is24Hour === undefined ? {} : { hourCycle: is24Hour ? "h23" : "h12" }),
  }).format(new Date(Date.UTC(2000, 0, 1, hours, minutes)));
}

/**
 * The daylight estimate while the mode is Day and night, else null. It is read when the mode is
 * chosen, again at each sunrise and sunset (at least hourly), and when the app comes back to the
 * foreground. Nothing runs in the other modes.
 */
export function makeDaylightAtom(options: {
  readonly mode: Atom.Atom<MobileThemeMode>;
  readonly clock: DaylightClock;
  readonly subscribeForeground: (onForeground: () => void) => () => void;
}): Atom.Atom<DaylightReading | null> {
  const { clock, subscribeForeground } = options;
  const watched = Atom.make((get) => {
    let now = clock.now();
    let reading = readDaylight(clock, now);
    let timer: ReturnType<typeof setTimeout> | undefined;
    function check() {
      now = clock.now();
      const next = readDaylight(clock, now);
      if (!sameReading(reading, next)) {
        reading = next;
        get.setSelf(next);
      }
      schedule();
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(check, msUntilDaylightChange(reading, now, reading.timeZone));
    }
    schedule();
    const unsubscribe = subscribeForeground(check);
    get.addFinalizer(() => {
      clearTimeout(timer);
      unsubscribe();
    });
    return reading;
  });
  return Atom.make((get) => (get(options.mode) === "day-night" ? get(watched) : null));
}

/** Only whether it is dark, which flips at sunrise and sunset; a new day's times change nothing. */
export function makeDaylightDarkAtom(
  daylight: Atom.Atom<DaylightReading | null>,
): Atom.Atom<{ readonly dark: boolean } | null> {
  return Atom.make((get) => {
    const reading = get(daylight);
    return reading === null ? null : { dark: reading.dark };
  }).pipe(
    Atom.withEquality(
      (left: { readonly dark: boolean } | null, right: { readonly dark: boolean } | null) =>
        left?.dark === right?.dark,
    ),
  );
}
