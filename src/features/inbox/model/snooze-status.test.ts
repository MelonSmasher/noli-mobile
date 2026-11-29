import { NOW, thread } from "../__fixtures__/threads";
import {
  customSnoozeUntil,
  isSnoozed,
  nextSnoozeTick,
  snoozeCountdown,
  snoozePresets,
} from "./snooze";
import { agentSummary, badgeInitials, matchesStatus, relativeTime, rowStatus } from "./status";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("snooze", () => {
  it("is a visibility overlay that expires by the clock", () => {
    expect(isSnoozed({ snoozed_until_ms: NOW + 1 }, NOW)).toBe(true);
    expect(isSnoozed({ snoozed_until_ms: NOW }, NOW)).toBe(false);
    expect(isSnoozed({ snoozed_until_ms: null }, NOW)).toBe(false);
  });

  it("counts down rounding up, never to 0m", () => {
    expect(snoozeCountdown(NOW + 1, NOW)).toBe("1m");
    expect(snoozeCountdown(NOW + HOUR, NOW)).toBe("1h");
    expect(snoozeCountdown(NOW + HOUR + 1, NOW)).toBe("2h");
    expect(snoozeCountdown(NOW + 25 * HOUR, NOW)).toBe("2d");
    expect(snoozeCountdown(NOW - 1, NOW)).toBe("now");
  });

  it("wakes once a minute or exactly at the next expiry", () => {
    const now = NOW + 15_000;
    expect(nextSnoozeTick([null, now - 1], now)).toBeNull();
    expect(nextSnoozeTick([now + 5_000, now + HOUR], now)).toBe(5_000);
    expect(nextSnoozeTick([now + HOUR], now)).toBe(45_000);
  });

  it("offers In 3 hours, Tomorrow 09:00 and next Monday 09:00 in local time", () => {
    const wednesday = new Date(2026, 9, 14, 22, 30);
    const [three, tomorrow, nextWeek] = snoozePresets(wednesday);
    expect(three!.untilMs).toBe(wednesday.getTime() + 3 * HOUR);
    const t = new Date(tomorrow!.untilMs);
    expect([t.getDate(), t.getHours(), t.getMinutes()]).toEqual([15, 9, 0]);
    const w = new Date(nextWeek!.untilMs);
    expect([w.getDay(), w.getDate(), w.getHours()]).toEqual([1, 19, 9]);
  });

  it("never offers Next week as a second Tomorrow on a Sunday", () => {
    const sunday = new Date(2026, 9, 18, 10, 0);
    const [, tomorrow, nextWeek] = snoozePresets(sunday);
    expect(nextWeek!.untilMs).toBeGreaterThan(tomorrow!.untilMs);
    expect(new Date(nextWeek!.untilMs).getDate()).toBe(26);
  });

  it("accepts only a positive custom duration", () => {
    expect(customSnoozeUntil("90", "minutes", NOW)).toBe(NOW + 90 * MINUTE);
    expect(customSnoozeUntil("1.5", "days", NOW)).toBe(NOW + 36 * HOUR);
    for (const bad of ["", " ", "0", "-1", "abc", "1e400"]) {
      expect(customSnoozeUntil(bad, "hours", NOW)).toBeNull();
    }
  });
});

describe("row status", () => {
  it.each([
    ["running", "Working"],
    ["starting", "Working"],
    ["needs_input", "Needs input"],
    ["failed", "Failed"],
    ["settling", "Settling"],
    ["waiting", "Waiting on task"],
  ] as const)("%s reads %s", (activity, label) => {
    expect(rowStatus(thread("t", { activity }), NOW).label).toBe(label);
  });

  it("shows the age of an idle thread", () => {
    expect(rowStatus(thread("t", { last_activity_ms: NOW - 30_000 }), NOW).label).toBe("now");
    expect(rowStatus(thread("t", { last_activity_ms: NOW - 5 * MINUTE }), NOW).label).toBe("5m");
  });

  it("formats ages like desktop", () => {
    expect(relativeTime(NOW + 10_000, NOW)).toBe("now");
    expect(relativeTime(NOW - 3 * HOUR, NOW)).toBe("3h");
    expect(relativeTime(NOW - 2 * 24 * HOUR, NOW)).toBe("2d");
    expect(relativeTime(NOW - 14 * 24 * HOUR, NOW)).toBe("2w");
    expect(relativeTime(Date.UTC(2026, 0, 3, 12), NOW)).toBe("Jan 3");
  });

  it("counts agents only when there are any", () => {
    expect(agentSummary({})).toBeNull();
    expect(agentSummary({ active_agent_count: 1 })).toBe("1 agent");
    expect(agentSummary({ active_agent_count: 3, waiting_agent_count: 1 })).toBe(
      "3 agents · 1 waiting",
    );
    expect(agentSummary({ active_agent_count: 0, waiting_agent_count: 1 })).toBe("1 waiting");
  });

  it("puts proposals, questions and failures under Needs you", () => {
    expect(matchesStatus(thread("t", { waiting_agent_count: 1 }), "needsYou")).toBe(true);
    expect(matchesStatus(thread("t", { activity: "failed" }), "needsYou")).toBe(true);
    expect(matchesStatus(thread("t", { activity: "running" }), "needsYou")).toBe(false);
  });

  it("derives badge initials from words", () => {
    expect(badgeInitials("noli-mobile")).toBe("NM");
    expect(badgeInitials("dotfiles")).toBe("DO");
    expect(badgeInitials("")).toBe("?");
  });
});
