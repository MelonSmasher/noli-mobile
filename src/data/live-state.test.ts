import type { LiveState } from "@melonsmasher/noli-contracts";

import { agentFixture, listResult, MAIN } from "../features/agents/__fixtures__/agents";
import { applyLiveEvent, applyLiveState, emptyLive } from "./live-state";

const a = agentFixture({ id: "a", task: "first" });
const b = agentFixture({ id: "b", task: "second" });
const c = agentFixture({ id: "c", task: "third" });

function liveWith(agents: LiveState["subagents"], controls = true): LiveState {
  return {
    capabilities: [],
    process: "live",
    queue: { follow_up: [], steering: [] },
    running_tools: [],
    statuses: [],
    subagents: agents,
    widgets: [],
    agent_controls: controls ? listResult(agents) : null,
  };
}

describe("subagents_changed", () => {
  it("upserts by id in place, appends new rows and applies removed first", () => {
    const view = applyLiveState(emptyLive(), liveWith([MAIN, a, b]));
    const changedA = { ...a, task: "first, again" };
    const next = applyLiveEvent(view, {
      event: "subagents_changed",
      // `b` is removed and sent again: it leaves first, then returns at the end.
      agents: [c, changedA, b],
      removed: ["b"],
    });
    const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
    expect(ids(next.live!.subagents)).toEqual(["main", "a", "c", "b"]);
    expect(next.live!.subagents[1]).toBe(changedA);
    // Unchanged rows keep their identity.
    expect(next.live!.subagents[0]).toBe(MAIN);
    expect(ids(next.live!.agent_controls!.agents)).toEqual(["main", "a", "c", "b"]);
  });

  it("is a delta, not a whole roster (negative control: `subagents` replaces it)", () => {
    const view = applyLiveState(emptyLive(), liveWith([MAIN, a, b]));
    const delta = applyLiveEvent(view, { event: "subagents_changed", agents: [c] });
    const whole = applyLiveEvent(view, { event: "subagents", agents: [c] });
    expect(delta.live!.subagents.map((row) => row.id)).toEqual(["main", "a", "b", "c"]);
    expect(whole.live!.subagents.map((row) => row.id)).toEqual(["c"]);
  });

  it("leaves absent agent controls absent and ignores events before a live state", () => {
    const view = applyLiveState(emptyLive(), liveWith([MAIN, a], false));
    const next = applyLiveEvent(view, { event: "subagents_changed", agents: [], removed: ["a"] });
    expect(next.live!.subagents).toEqual([MAIN]);
    expect(next.live!.agent_controls).toBeNull();
    expect(applyLiveEvent(emptyLive(), { event: "subagents_changed", agents: [a] }).live).toBe(
      null,
    );
  });
});
