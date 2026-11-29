import { DEFAULT_PREFERENCES } from "./preferences";
import { terminalMenu, terminalStatusLabel } from "./menu";

// The options menu, laid out as T3's ThreadTerminalRouteScreen header:
// text size, the sessions, then "Open new terminal".

const BASE = {
  machineLabel: "workstation",
  online: true,
  tabs: [
    { id: 1, status: "live" as const },
    { id: 4, status: "exited" as const },
  ],
  active: 4,
  preferences: DEFAULT_PREFERENCES,
};

test("text size first as an inline group, then each shell, then Open new terminal", () => {
  const items = terminalMenu(BASE);
  expect(items.slice(0, 4).map((item) => item.title)).toEqual([
    "Text size",
    "Shell 1",
    "Shell 2",
    "Open new terminal",
  ]);
  expect(items[0]).toMatchObject({ inline: true });
  expect(items[0]!.items!.map((item) => [item.id, item.title, item.disabled])).toEqual([
    ["smaller", "A- 12 pt", false],
    ["larger", "A+ 14 pt", false],
  ]);
  expect(items[3]).toMatchObject({ id: "new", subtitle: "Start another shell on workstation" });
});

test("session rows select their tab, check the active one and show its status", () => {
  const [, first, second] = terminalMenu(BASE);
  expect(first).toMatchObject({ id: "session:1", subtitle: "Ready", checked: false });
  expect(second).toMatchObject({ id: "session:4", subtitle: "Exited", checked: true });
});

test("text size stops at the smallest and largest sizes", () => {
  const small = terminalMenu({ ...BASE, preferences: { ...DEFAULT_PREFERENCES, fontSize: 10 } });
  expect(small[0]!.items!.map((item) => [item.title, item.disabled])).toEqual([
    ["A- 10 pt", true],
    ["A+ 11 pt", false],
  ]);
  const large = terminalMenu({ ...BASE, preferences: { ...DEFAULT_PREFERENCES, fontSize: 20 } });
  expect(large[0]!.items!.map((item) => [item.title, item.disabled])).toEqual([
    ["A- 18 pt", false],
    ["A+ 20 pt", true],
  ]);
});

test("offline, no new shell or restart; with no shell, nothing to close", () => {
  const items = terminalMenu({ ...BASE, online: false, tabs: [], active: null });
  const byId = Object.fromEntries(items.map((item) => [item.id, item]));
  expect(items.some((item) => item.id.startsWith("session:"))).toBe(false);
  expect(byId.new!.disabled).toBe(true);
  expect(byId.restart!.disabled).toBe(true);
  expect(byId.close!.disabled).toBe(true);
});

test("ids are unique across the whole menu, submenu included", () => {
  const ids = terminalMenu(BASE).flatMap((item) => [
    item.id,
    ...(item.items ?? []).map((sub) => sub.id),
  ]);
  expect(new Set(ids).size).toBe(ids.length);
});

test("every status has a label", () => {
  expect(
    (
      [
        "starting",
        "live",
        "reconnecting",
        "exited",
        "missing",
        "limit",
        "failed",
        "closed",
      ] as const
    ).map(terminalStatusLabel),
  ).toEqual([
    "Starting",
    "Ready",
    "Reconnecting",
    "Exited",
    "Closed by the machine",
    "Not started",
    "Error",
    "Closed",
  ]);
});
