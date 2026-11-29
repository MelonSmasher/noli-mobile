import { machine, NOW, project, SERVER, thread } from "../__fixtures__/threads";
import {
  buildInbox,
  NO_FILTERS,
  NO_PROJECT,
  projectGroupKey,
  rowKey,
  type InboxFilters,
} from "./inbox";
import { InboxOverlays, overlayScope } from "./overlays";
import { ThreadOrder } from "./thread-order";

/** Machine "m" as the fixtures' server answers for it. */
const M = overlayScope("m", SERVER);

const build = (
  machines: Parameters<typeof buildInbox>[0],
  filters: Partial<InboxFilters> = {},
  overlays = new InboxOverlays(),
  order = new ThreadOrder(),
) => buildInbox(machines, overlays, order, { ...NO_FILTERS, ...filters }, NOW);

const ids = (rows: readonly { machineId: string; thread: { id: string } }[]) =>
  rows.map((row) => `${row.machineId}/${row.thread.id}`);

describe("merging machines", () => {
  it("keeps colliding thread ids on two machines apart", () => {
    const view = build([
      machine("m-a", [thread("t1", { title: "On A" })], { label: "Workstation" }),
      machine("m-b", [thread("t1", { title: "On B" })], { label: "Laptop" }),
    ]);
    expect(view.active).toHaveLength(2);
    const keys = new Set(view.active.map((row) => row.key));
    expect(keys.size).toBe(2);
    const a = view.active.find((row) => row.machineId === "m-a")!;
    const b = view.active.find((row) => row.machineId === "m-b")!;
    expect([a.thread.title, a.machineLabel]).toEqual(["On A", "Workstation"]);
    expect([b.thread.title, b.machineLabel]).toEqual(["On B", "Laptop"]);
  });

  it("keys rows by machine id, so a renamed machine keeps its rows", () => {
    const order = new ThreadOrder();
    const overlays = new InboxOverlays();
    const before = build([machine("m-a", [thread("t1")], { label: "Old" })], {}, overlays, order);
    const after = build([machine("m-a", [thread("t1")], { label: "New" })], {}, overlays, order);
    expect(after.active[0]!.key).toBe(before.active[0]!.key);
    expect(after.active[0]!.machineLabel).toBe("New");
  });

  it("resolves project names per machine, even when project ids collide", () => {
    const view = build([
      machine("m-a", [thread("t1", { project_id: "p1" })], { projects: [project("p1", "noli")] }),
      machine("m-b", [thread("t2", { project_id: "p1" })], {
        projects: [project("p1", "dotfiles")],
      }),
      machine("m-c", [thread("t3", { project_id: null })], { projects: [] }),
      machine("m-d", [thread("t4", { project_id: "gone" })], { projects: [] }),
    ]);
    const names = Object.fromEntries(view.active.map((row) => [row.thread.id, row.projectName]));
    expect(names).toEqual({ t1: "noli", t2: "dotfiles", t3: "No project", t4: "gone" });
  });

  it("marks rows with a local draft", () => {
    const view = build([
      machine("m-a", [thread("t1"), thread("t2")], { draftThreadIds: new Set(["t2"]) }),
    ]);
    expect(view.active.map((row) => [row.thread.id, row.hasDraft])).toEqual(
      expect.arrayContaining([
        ["t1", false],
        ["t2", true],
      ]),
    );
  });
});

describe("shelves", () => {
  it("puts snoozed threads in Snoozed even when settled or running", () => {
    const view = build([
      machine("m", [
        thread("running-snoozed", { activity: "running", snoozed_until_ms: NOW + 60_000 }),
        thread("settled-snoozed", {
          settlement: { settled: true, kept_active: false, auto_settle_disabled: false },
          snoozed_until_ms: NOW + 30_000,
        }),
        thread("expired", { snoozed_until_ms: NOW - 1 }),
      ]),
    ]);
    expect(ids(view.snoozed)).toEqual(["m/settled-snoozed", "m/running-snoozed"]);
    expect(ids(view.active)).toEqual(["m/expired"]);
  });

  it("orders Settled by last activity and Active with idle threads above working ones", () => {
    const settled = { settled: true, kept_active: false, auto_settle_disabled: false };
    const view = build([
      machine("m", [
        thread("working-new", { activity: "running", last_activity_ms: NOW - 1_000 }),
        thread("idle-old", { last_activity_ms: NOW - 90_000 }),
        thread("needs", { activity: "needs_input", last_activity_ms: NOW - 50_000 }),
        thread("s-old", { settlement: settled, last_activity_ms: NOW - 9_000 }),
        thread("s-new", { settlement: settled, last_activity_ms: NOW - 1_000 }),
      ]),
    ]);
    expect(ids(view.active)).toEqual(["m/needs", "m/idle-old", "m/working-new"]);
    expect(ids(view.settled)).toEqual(["m/s-new", "m/s-old"]);
  });

  it("moves a row up only when it changes after the first live list", () => {
    const order = new ThreadOrder();
    const overlays = new InboxOverlays();
    const a = thread("a", { last_activity_ms: NOW - 1_000 });
    const b = thread("b", { last_activity_ms: NOW - 5_000 });
    expect(ids(build([machine("m", [a, b])], {}, overlays, order).active)).toEqual(["m/a", "m/b"]);
    // Re-reading the same rows (opening a thread, a re-render) never reorders.
    expect(ids(build([machine("m", [a, b])], {}, overlays, order).active)).toEqual(["m/a", "m/b"]);
    const bActive = { ...b, last_activity_ms: NOW - 4_000, revision: 11 };
    expect(ids(build([machine("m", [a, bActive])], {}, overlays, order).active)).toEqual([
      "m/b",
      "m/a",
    ]);
  });

  it("puts a thread that appears in a live inbox already seen at the top of its group", () => {
    const order = new ThreadOrder();
    const overlays = new InboxOverlays();
    const old = thread("old", { last_activity_ms: NOW - 1_000 });
    build([machine("m", [old])], {}, overlays, order);
    const created = thread("new", { last_activity_ms: NOW - 10_000 });
    expect(ids(build([machine("m", [old, created])], {}, overlays, order).active)).toEqual([
      "m/new",
      "m/old",
    ]);
  });

  it("keeps a cached machine's rows in submission order when it comes online", () => {
    const order = new ThreadOrder();
    const overlays = new InboxOverlays();
    const x = thread("x", { last_activity_ms: NOW - 1_000 });
    const y = thread("y", { last_activity_ms: NOW - 2_000 });
    build([machine("m", [x], { source: "cache", online: false })], {}, overlays, order);
    expect(ids(build([machine("m", [x, y])], {}, overlays, order).active)).toEqual(["m/x", "m/y"]);
  });
});

describe("offline machines", () => {
  it("keeps their cached rows, dated, next to live machines", () => {
    const savedMs = NOW - 3_600_000;
    const view = build([
      machine("live", [thread("t1")]),
      machine("off", [thread("t2")], { online: false, source: "cache", savedMs }),
    ]);
    const off = view.active.find((row) => row.machineId === "off")!;
    const live = view.active.find((row) => row.machineId === "live")!;
    expect([off.online, off.savedMs]).toEqual([false, savedMs]);
    expect([live.online, live.savedMs]).toEqual([true, null]);
  });
});

describe("search and filters", () => {
  const machines = [
    machine(
      "m-a",
      [
        thread("t1", {
          title: "Fix pairing timeout",
          workspace: { kind: "worktree", path: "/w", branch: "fix/pair" },
        }),
        thread("t2", { title: "Docs", project_id: null }),
      ],
      { label: "Workstation", online: false, source: "cache", savedMs: NOW - 1 },
    ),
    machine("m-b", [thread("t3", { title: "Inbox rows", activity: "running" })], {
      label: "Laptop",
    }),
  ];

  it("finds threads across machines by title, machine and branch from the cache", () => {
    expect(ids(build(machines, { search: "pair tmout" }).active)).toEqual(["m-a/t1"]);
    expect(ids(build(machines, { search: "laptop" }).active)).toEqual(["m-b/t3"]);
    expect(ids(build(machines, { search: "fix/pair" }).active)).toEqual(["m-a/t1"]);
    expect(build(machines, { search: "zzz" }).active).toEqual([]);
  });

  it("filters by machine, project-less, and status", () => {
    expect(ids(build(machines, { machineId: "m-b" }).active)).toEqual(["m-b/t3"]);
    expect(ids(build(machines, { project: NO_PROJECT }).active)).toEqual(["m-a/t2"]);
    expect(ids(build(machines, { status: "working" }).active)).toEqual(["m-b/t3"]);
  });

  it("groups one repository's checkouts on two machines under one project filter", () => {
    const repository = {
      host: "git.example",
      key: "git.example/team/noli",
      path: "team/noli",
      remote: "origin",
    };
    const twoCheckouts = [
      machine("m-a", [thread("t1", { project_id: "pa" })], {
        projects: [project("pa", "noli", { repository })],
      }),
      machine("m-b", [thread("t2", { project_id: "pb" })], {
        projects: [project("pb", "noli", { repository })],
      }),
      machine("m-c", [thread("t3", { project_id: "pc" })], { projects: [project("pc", "noli")] }),
    ];
    const view = build(twoCheckouts);
    expect(view.projects.map((option) => option.machines.length).sort()).toEqual([1, 2]);
    const shared = projectGroupKey("m-a", twoCheckouts[0]!.projects[0]!);
    expect(ids(build(twoCheckouts, { project: shared }).active).sort()).toEqual([
      "m-a/t1",
      "m-b/t2",
    ]);
  });

  it("reports each project's shelves regardless of search, following the machine filter", () => {
    const settled = { settled: true, kept_active: false, auto_settle_disabled: false };
    const view = build(
      [
        machine("m-a", [thread("t1"), thread("t2", { settlement: settled })]),
        machine("m-b", [thread("t3", { snoozed_until_ms: NOW + 1_000 })]),
      ],
      { search: "nothing matches this" },
    );
    // Without a shared remote each machine's checkout is its own project.
    expect(view.projects.map((option) => [option.machines, [...option.shelves].sort()])).toEqual(
      expect.arrayContaining([
        [["m-a"], ["active", "settled"]],
        [["m-b"], ["snoozed"]],
      ]),
    );
    const onlyA = build(
      [
        machine("m-a", [thread("t1")]),
        machine("m-b", [thread("t3", { snoozed_until_ms: NOW + 1_000 })]),
      ],
      {
        machineId: "m-a",
      },
    );
    expect([...onlyA.projects[0]!.shelves]).toEqual(["active"]);
  });
});

describe("lifecycle overlays", () => {
  it("hides a row while its archive is in flight and brings it back on failure", () => {
    const overlays = new InboxOverlays();
    const machines = [machine("m", [thread("t1")])];
    const id = overlays.begin(M, "t1", { patch: {}, removed: true });
    expect(build(machines, {}, overlays).active).toEqual([]);
    overlays.finish(M, "t1", id, null);
    expect(ids(build(machines, {}, overlays).active)).toEqual(["m/t1"]);
  });

  it("shows the reply row until the stream catches up, and never an older reply", () => {
    const overlays = new InboxOverlays();
    const id = overlays.begin(M, "t1", { patch: { title: "Typed" }, removed: false });
    overlays.finish(M, "t1", id, thread("t1", { title: "Server", revision: 12 }));
    expect(
      build([machine("m", [thread("t1", { revision: 10 })])], {}, overlays).active[0]!.thread.title,
    ).toBe("Server");
    // The stream moved past the reply: the stream wins.
    const newer = thread("t1", { title: "Later", revision: 13 });
    expect(build([machine("m", [newer])], {}, overlays).active[0]!.thread.title).toBe("Later");
    overlays.accept(M, thread("t1", { title: "Stale reply", revision: 11 }), overlays.ticket());
    expect(build([machine("m", [newer])], {}, overlays).active[0]!.thread.title).toBe("Later");
  });

  it("adds an unarchived thread from its reply before the stream lists it", () => {
    const overlays = new InboxOverlays();
    overlays.accept(M, thread("back", { revision: 20 }), overlays.ticket());
    expect(ids(build([machine("m", [])], {}, overlays).active)).toEqual(["m/back"]);
    expect(ids(build([machine("other", [])], {}, overlays).active)).toEqual([]);
  });

  it("never brings back a thread the stream dropped after the command was issued", () => {
    const overlays = new InboxOverlays();
    const listed = thread("t1", { revision: 10 });
    overlays.prune(M, new Map([["t1", listed]]), true);
    // Rename issued; desktop archives the thread; the phone's stream drops it
    // before the rename's (older, still active) reply arrives.
    const id = overlays.begin(M, "t1", { patch: { title: "Renamed" }, removed: false });
    overlays.prune(M, new Map(), true);
    overlays.finish(M, "t1", id, thread("t1", { title: "Renamed", revision: 11 }));
    expect(build([machine("m", [])], {}, overlays).active).toEqual([]);
    // Later inbox updates don't resurrect it either.
    overlays.prune(M, new Map(), true);
    expect(overlays.confirmedIds(M)).toEqual([]);
    expect(build([machine("m", [])], {}, overlays).active).toEqual([]);
  });

  it("shows a thread unarchived after its removal was seen, before the stream lists it", () => {
    const overlays = new InboxOverlays();
    overlays.prune(M, new Map([["t1", thread("t1", { revision: 10 })]]), true);
    overlays.prune(M, new Map(), true);
    const ticket = overlays.ticket();
    overlays.accept(M, thread("t1", { title: "Back", revision: 30 }), ticket);
    expect(ids(build([machine("m", [])], {}, overlays).active)).toEqual(["m/t1"]);
  });

  it("keeps a deleted row hidden until the live stream drops it", () => {
    const overlays = new InboxOverlays();
    const id = overlays.begin(M, "t1", { patch: {}, removed: true });
    overlays.finish(M, "t1", id, "deleted");
    const stillListed = thread("t1", { revision: 99 });
    expect(build([machine("m", [stillListed])], {}, overlays).active).toEqual([]);
    overlays.prune(M, new Map(), true);
    expect(ids(build([machine("m", [stillListed])], {}, overlays).active)).toEqual(["m/t1"]);
  });

  it("marks rows whose command is still running", () => {
    const overlays = new InboxOverlays();
    overlays.begin(M, "t1", { patch: { unread: false }, removed: false });
    const row = build([machine("m", [thread("t1", { unread: true })])], {}, overlays).active[0]!;
    expect([row.pending, row.thread.unread]).toEqual([true, false]);
    expect(row.key).toBe(rowKey("m", "t1"));
  });

  it("drops a reset server's overlays and ignores its late replies", () => {
    const overlays = new InboxOverlays();
    // An unarchive's reply adds a thread the old server's stream never listed.
    overlays.prune(M, new Map(), true);
    overlays.accept(M, thread("old", { revision: 20 }), overlays.ticket());
    const pending = overlays.begin(M, "t1", { patch: { title: "Renamed" }, removed: false });
    expect(ids(build([machine("m", [])], {}, overlays).active)).toEqual(["m/old"]);

    // The machine now answers as a new server with an empty inbox.
    const reset = [machine("m", [], { serverId: "srv-2" })];
    expect(build(reset, {}, overlays).active).toEqual([]);
    overlays.prune(overlayScope("m", "srv-2"), new Map(), true);
    expect(overlays.confirmedIds(M)).toEqual([]);
    // A reply from the old server arriving now is not shown on the new one.
    overlays.finish(M, "t1", pending, thread("t1", { title: "Renamed", revision: 21 }));
    overlays.accept(M, thread("late", { revision: 22 }), overlays.ticket());
    expect(build(reset, {}, overlays).active).toEqual([]);
    expect(overlays.confirmedIds(M)).toEqual([]);
  });
});
