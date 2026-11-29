import { agentFixture, capabilities, MAIN } from "./__fixtures__/agents";
import {
  canStop,
  childPlace,
  childTarget,
  controlReason,
  defaultFilter,
  emptyLabel,
  filterCounts,
  readOnlyReason,
  rosterAgents,
  rosterRows,
  type AgentScope,
} from "./model";

const LIVE: AgentScope = {
  online: true,
  rootLive: true,
  archived: false,
  superseded: false,
  capabilities: capabilities(),
};

describe("rosterAgents", () => {
  it("lets the newer source replace a row by id: list, then controls, then live rows", () => {
    const listed = agentFixture({ id: "a", status: "pending", state: "running" });
    const controlled = agentFixture({ id: "a", status: "running" });
    const live = agentFixture({ id: "a", status: "completed", state: "idle" });
    const other = agentFixture({ id: "b" });
    const merged = rosterAgents(
      [listed, other],
      { agents: [controlled], capabilities: {}, definitions: [], discovery: null as never },
      [live],
    );
    expect(merged).toEqual([live, other]);
  });
});

describe("scope and controls", () => {
  it("names the first reason controls are off, the earlier-session one before offline", () => {
    expect(readOnlyReason(LIVE)).toBeNull();
    expect(readOnlyReason({ ...LIVE, online: false, superseded: true })).toMatch(/earlier session/);
    expect(readOnlyReason({ ...LIVE, online: false })).toMatch(/offline/);
    expect(readOnlyReason({ ...LIVE, rootLive: false })).toMatch(/never starts it/);
    expect(readOnlyReason({ ...LIVE, archived: true })).toMatch(/Archived/);
  });

  it("offers no control to advisors, the root, unknown kinds, terminated or unknown lifecycles", () => {
    const sub = agentFixture({ id: "s" });
    expect(controlReason(sub, LIVE)).toBeNull();
    expect(controlReason({ ...sub, kind: "advisor" }, LIVE)).toMatch(/Advisors/);
    expect(controlReason(MAIN, LIVE)).toMatch(/own session/);
    expect(controlReason({ ...sub, kind: "unknown" }, LIVE)).toMatch(/Only child agents/);
    expect(controlReason({ ...sub, kind: undefined }, LIVE)).toMatch(/Only child agents/);
    expect(controlReason({ ...sub, state: "terminated" }, LIVE)).toMatch(/can't be revived/);
    expect(controlReason({ ...sub, state: undefined }, LIVE)).toMatch(/unknown/);
    // A read-only scope wins over the agent's own reason.
    expect(controlReason({ ...sub, kind: "advisor" }, { ...LIVE, online: false })).toMatch(
      /offline/,
    );
  });

  it("shows Stop only for an active, controllable child whose kill the bridge offers", () => {
    const working = agentFixture({ id: "w", status: "running", state: "running", live: true });
    const parkedQueued = agentFixture({
      id: "q",
      status: "pending",
      state: undefined,
      live: false,
    });
    expect(canStop(working, LIVE)).toBe(true);
    expect(canStop({ ...working, state: "idle", status: "idle" }, LIVE)).toBe(false);
    expect(canStop({ ...working, status: "completed" }, LIVE)).toBe(false);
    expect(canStop(working, { ...LIVE, capabilities: capabilities(["agents.kill.live"]) })).toBe(
      false,
    );
    // Unknown lifecycle: no control even though the status reads pending.
    expect(canStop(parkedQueued, LIVE)).toBe(false);
    expect(canStop(working, { ...LIVE, capabilities: null })).toBe(false);
    expect(canStop(working, { ...LIVE, rootLive: false })).toBe(false);
  });

  it("targets the composer at the child, with Run turn for a resting one and per-delivery gaps", () => {
    const parked = agentFixture({ id: "p", agent: "reviewer", state: "parked", status: "idle" });
    const target = childTarget(parked, {
      ...LIVE,
      capabilities: capabilities(["agents.followUp"]),
    });
    expect(target).toMatchObject({
      agentId: "p",
      name: "reviewer",
      running: false,
      parked: true,
      blocked: null,
      unavailable: { steer: null, turn: null },
    });
    expect(target.unavailable.follow_up).toMatch(/agents.followUp/);
    expect(childTarget(parked, { ...LIVE, capabilities: null }).unavailable.turn).toMatch(
      /hasn't reported/,
    );
  });
});

describe("roster rows", () => {
  const lead = agentFixture({ id: "lead", agent: "planner", task: "Plan the work" });
  const done = agentFixture({
    id: "done",
    agent: "writer",
    parent_id: "lead",
    status: "completed",
    state: "idle",
  });
  const nested = agentFixture({ id: "nested", agent: "tester", parent_id: "lead" });
  const all = [MAIN, lead, done, nested];

  it("defaults to Running while a child works, otherwise All, and counts each filter", () => {
    const children = [lead, done, nested];
    expect(defaultFilter(children, true)).toBe("running");
    expect(defaultFilter([done], true)).toBe("all");
    // A stopped root stops every active child.
    expect(defaultFilter(children, false)).toBe("all");
    expect(filterCounts([lead, done, nested], true)).toEqual({ running: 2, done: 1, all: 3 });
  });

  it("nests children under their parent, never lists the root, and filters and searches", () => {
    expect(
      rosterRows(all, { filter: "all", query: "", rootLive: true }).map((row) => [
        row.agent.id,
        row.depth,
      ]),
    ).toEqual([
      ["lead", 0],
      ["done", 1],
      ["nested", 1],
    ]);
    expect(
      rosterRows(all, { filter: "done", query: "", rootLive: true }).map((row) => row.agent.id),
    ).toEqual(["done"]);
    // Search matches the parent's name too.
    expect(
      rosterRows(all, { filter: "all", query: "PLANNER", rootLive: true }).map((r) => r.agent.id),
    ).toEqual(["lead", "done", "nested"]);
    expect(rosterRows(all, { filter: "all", query: "zzz", rootLive: true })).toEqual([]);
  });

  it("has an honest empty label per filter and search", () => {
    expect(emptyLabel("running", "")).toBe("No running agents");
    expect(emptyLabel("done", "")).toBe("No finished agents");
    expect(emptyLabel("all", "")).toBe("No agents observed yet");
    expect(emptyLabel("running", "x")).toBe("No matching agents");
  });
});

describe("childPlace", () => {
  const a = agentFixture({ id: "a" });
  const b = agentFixture({ id: "b" });
  const c = agentFixture({ id: "c" });
  const grand = agentFixture({ id: "g", parent_id: "b" });

  it("places a child among its siblings, wrapping, with its parent and lineage", () => {
    const all = [MAIN, a, b, c, grand];
    expect(childPlace(all, "a")).toMatchObject({
      parent: null,
      previous: "c",
      next: "b",
      position: 1,
      siblings: 3,
    });
    const place = childPlace(all, "g");
    expect(place.parent?.id).toBe("b");
    expect(place.path.map((agent) => agent.id)).toEqual(["b", "g"]);
    expect(place).toMatchObject({ previous: null, next: null, position: 1, siblings: 1 });
  });

  it("treats a parent missing from the roster as the root, like the package's siblingId", () => {
    const orphan = agentFixture({ id: "o", parent_id: "gone" });
    const all = [MAIN, a, orphan];
    // Without a main row, both resolve to no parent and are siblings.
    expect(childPlace([a, orphan], "o")).toMatchObject({ siblings: 2, position: 2 });
    // `a` hangs under "main" which is present; the orphan has no parent in the roster.
    expect(childPlace(all, "o")).toMatchObject({ siblings: 1, previous: null, next: null });
  });
});
