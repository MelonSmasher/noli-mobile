import type { Daylight } from "@melonsmasher/noli-presentation/themes";

const MINUTE = 60_000;
/** Day-night re-checks at least hourly, so a new date, DST or zone change is picked up. */
const MAX_WAIT_MINUTES = 60;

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
 * Milliseconds until the next sunrise or sunset (one second past it), capped at
 * an hour.
 */
export function msUntilDaylightChange(daylight: Daylight, now: Date, timeZone: string): number {
  if (daylight.polar) return MAX_WAIT_MINUTES * MINUTE;
  const minute = localMinute(now, timeZone);
  const until = (boundary: number) => (((boundary - minute) % 1440) + 1440) % 1440 || 1440;
  const wait = Math.min(until(daylight.sunrise), until(daylight.sunset), MAX_WAIT_MINUTES);
  return Math.ceil(wait * MINUTE) + 1000;
}
