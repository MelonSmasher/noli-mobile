/**
 * Snooze is a visibility overlay (`ThreadSummary.snoozed_until_ms`): native
 * work keeps running and expiry is derived here, not sent by the server.
 * Semantics follow desktop `app/src/lib/snooze.ts`; the issue's presets are
 * In 3 hours, Tomorrow 09:00 and Next week (Monday 09:00), plus custom.
 */
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** ECMAScript's largest representable time value. */
const MAX_TIME_MS = 8_640_000_000_000_000;

export function isSnoozed(thread: { snoozed_until_ms?: number | null }, now: number): boolean {
  const until = thread.snoozed_until_ms;
  return until != null && Number.isFinite(until) && until > now;
}

/** Rounds up like T3 so a hidden thread never reads "0m". */
export function snoozeCountdown(untilMs: number, now: number): string {
  const remaining = untilMs - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return "now";
  if (remaining < HOUR_MS) return `${Math.ceil(remaining / MINUTE_MS)}m`;
  if (remaining < DAY_MS) return `${Math.ceil(remaining / HOUR_MS)}h`;
  return `${Math.ceil(remaining / DAY_MS)}d`;
}

/**
 * Milliseconds until a snoozed row's countdown or shelf next changes, or null
 * when nothing is snoozed: one wake per wall-clock minute plus one per expiry,
 * however many rows there are.
 */
export function nextSnoozeTick(
  untils: Iterable<number | null | undefined>,
  now: number,
): number | null {
  let expiry: number | null = null;
  for (const until of untils) {
    if (until == null || !Number.isFinite(until) || until <= now) continue;
    if (expiry === null || until - now < expiry) expiry = until - now;
  }
  return expiry === null ? null : Math.min(expiry, MINUTE_MS - (now % MINUTE_MS));
}

export interface SnoozePreset {
  readonly id: "three-hours" | "tomorrow" | "next-week";
  readonly label: string;
  readonly untilMs: number;
}

const TIME = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat("en", { weekday: "short" });

/**
 * The swipe/menu presets. Calendar choices use local date arithmetic rather
 * than 24-hour offsets, so DST never moves Tomorrow or Next week off 09:00.
 * Next week is the coming Monday; on a Sunday that is tomorrow, so it moves
 * to the Monday after rather than repeating Tomorrow.
 */
export function snoozePresets(now: Date): SnoozePreset[] {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const monday = new Date(now);
  monday.setDate(monday.getDate() + ((1 - now.getDay() + 7) % 7 || 7));
  monday.setHours(9, 0, 0, 0);
  if (monday.getTime() === tomorrow.getTime()) monday.setDate(monday.getDate() + 7);
  const threeHours = now.getTime() + 3 * HOUR_MS;
  return [
    { id: "three-hours", label: `In 3 hours (${TIME.format(threeHours)})`, untilMs: threeHours },
    { id: "tomorrow", label: `Tomorrow ${TIME.format(tomorrow)}`, untilMs: tomorrow.getTime() },
    {
      id: "next-week",
      label: `Next week (${WEEKDAY.format(monday)} ${TIME.format(monday)})`,
      untilMs: monday.getTime(),
    },
  ];
}

export type SnoozeUnit = "minutes" | "hours" | "days";

/** A custom duration from confirmation time; days are exactly 24 hours. Null when invalid. */
export function customSnoozeUntil(amount: string, unit: SnoozeUnit, now: number): number | null {
  const value = Number(amount.trim());
  if (amount.trim() === "" || !Number.isFinite(value) || value <= 0) return null;
  const step = unit === "minutes" ? MINUTE_MS : unit === "hours" ? HOUR_MS : DAY_MS;
  const until = Math.round(now + value * step);
  return Number.isSafeInteger(until) && until <= MAX_TIME_MS && until > now ? until : null;
}
