import type { UiCommand } from "@melonsmasher/noli-contracts";
import { StackActions } from "@react-navigation/native";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Alert, AppState, type AppStateStatus } from "react-native";

import { TestStorage } from "../../storage/testing/harness";
import { agentFixture, jobFixture, listResult, MAIN, outputPage } from "./__fixtures__/agents";
import { childKey, type SavedChild } from "./useChildConversation";
import { ROSTER_POLL_MS } from "./useRoster";
import {
  disposeStorages,
  liveItem,
  liveWith,
  MACHINE,
  renderThreadStack,
  settle,
  snapshotItem,
  startData,
  THREAD,
  type RealData,
} from "./testing/real-data";

/*
 * The Agents workspace over the real data layer (AppData on SQLite with the
 * facade double): roster polling, live counts, child history reads, child
 * controls, drafts and background-job cancels cross the production code.
 */

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "turn-uuid" }));

// LegendList mounts rows only after native measurement; render every row.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: never, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn(), scrollToIndex: jest.fn() }));
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        testID?: string;
      };
      return (
        <View testID={p.testID}>
          {p.ListHeaderComponent}
          {p.data.map((entry, index) => (
            <View key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</View>
          ))}
        </View>
      );
    }),
  };
});

const appState: ((state: AppStateStatus) => void)[] = [];
beforeEach(() => {
  appState.length = 0;
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appState.push(listener as (state: AppStateStatus) => void);
    return { remove: () => appState.splice(appState.indexOf(listener as never), 1) } as never;
  });
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
afterAll(disposeStorages);

const setAppState = async (state: AppStateStatus) => {
  await act(async () => {
    for (const listener of [...appState]) listener(state);
    await settle();
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    await settle();
    await jest.advanceTimersByTimeAsync(ms);
    await settle();
  });
};
const count = (h: RealData, name: string) => h.readNames().filter((read) => read === name).length;

const running = agentFixture({ id: "c1", agent: "reviewer", task: "Review the diff" });
const parked = agentFixture({
  id: "c2",
  agent: "writer",
  task: "Write the notes",
  state: "parked",
  status: "idle",
  live: false,
});
const advisor = agentFixture({ id: "adv", agent: "advisor", kind: "advisor" });
const ROSTER = [MAIN, running, parked, advisor];

/** The bridge's `agents.list` and `agents.output` for the roster above. */
function scriptReads(h: RealData, agents = ROSTER) {
  h.reads.set("agents.list", () => ({
    result: { command: "agents.list", result: listResult(agents) },
  }));
  h.reads.set("agents.output", (command) => {
    const id = (command as Extract<UiCommand, { command: "agents.output" }>).agent_id;
    return {
      result: {
        command: "agents.output",
        result: outputPage(id, [["assistant", `Output of ${id}.`, 100, `${id}-a1`]]),
      },
    };
  });
}

const PARAMS = { machine: MACHINE, thread: THREAD };

describe("the roster sheet", () => {
  it("polls agents.list every 5 s only while open, live and in the foreground", async () => {
    const h = await startData();
    scriptReads(h);
    const nav = await renderThreadStack(h.data);
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    // The conversation alone never polls the roster.
    await advance(ROSTER_POLL_MS * 2);
    expect(count(h, "agents.list")).toBe(0);

    await act(async () => {
      nav.navigate("Agents", PARAMS);
      await settle();
    });
    // The sheet holds the thread stream now; the server answers its open with a snapshot.
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    const opened = count(h, "agents.list");
    expect(opened).toBeGreaterThan(0);
    await advance(ROSTER_POLL_MS);
    expect(count(h, "agents.list")).toBe(opened + 1);
    await advance(ROSTER_POLL_MS);
    expect(count(h, "agents.list")).toBe(opened + 2);

    await setAppState("background");
    await advance(ROSTER_POLL_MS * 3);
    expect(count(h, "agents.list")).toBe(opened + 2);
    await setAppState("active");
    expect(count(h, "agents.list")).toBe(opened + 3);

    await act(async () => {
      nav.goBack();
      await settle();
    });
    await advance(ROSTER_POLL_MS * 3);
    expect(count(h, "agents.list")).toBe(opened + 3);
    await h.stop();
  });

  it("never polls while the root session is stopped, and says reading won't start it", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, { route: "Agents", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER), process: "exited" }));
    await advance(ROSTER_POLL_MS * 2);
    expect(count(h, "agents.list")).toBe(0);
    expect(screen.getByTestId("agents.readOnly")).toHaveTextContent(/never starts it/);
    await h.stop();
  });

  it("follows live events between polls, defaulting to Running while a child works", async () => {
    const h = await startData();
    scriptReads(h, [MAIN, parked]);
    await renderThreadStack(h.data, { route: "Agents", params: PARAMS });
    await h.snapshot(liveWith({ agents: [MAIN, parked] }));
    expect(screen.getByText("All 1")).toBeTruthy();
    expect(screen.getByTestId("roster.c2")).toBeTruthy();

    // A child starts: the live Subagents event alone moves the counts and the filter.
    await h.event({ event: "subagents", agents: [MAIN, parked, running] });
    expect(count(h, "agents.list")).toBe(1);
    expect(screen.getByText("Running 1")).toBeTruthy();
    expect(screen.getByText("All 2")).toBeTruthy();
    expect(screen.getByTestId("roster.c1")).toBeTruthy();
    expect(screen.queryByTestId("roster.c2")).toBeNull();
    await h.stop();
  });

  it("merges roster deltas into the live roster instead of replacing it", async () => {
    const h = await startData();
    scriptReads(h, [MAIN, parked]);
    await renderThreadStack(h.data, { route: "Agents", params: PARAMS });
    await h.snapshot(liveWith({ agents: [MAIN, parked] }));
    expect(screen.getByText("All 1")).toBeTruthy();

    // `subagents_changed` names only the changed row. Read as a whole roster
    // (the negative control) it would drop the parked child: All 1, not All 2.
    await h.event({ event: "subagents_changed", agents: [running] });
    expect(screen.getByText("Running 1")).toBeTruthy();
    expect(screen.getByText("All 2")).toBeTruthy();
    expect(screen.getByTestId("roster.c1")).toBeTruthy();

    // `removed` ids leave; an update replaces its row in place.
    await h.event({
      event: "subagents_changed",
      agents: [{ ...parked, task: "Write the release notes" }],
      removed: ["c1"],
    });
    expect(screen.getByText("All 1")).toBeTruthy();
    expect(screen.queryByText("Running 1")).toBeNull();
    expect(screen.getByTestId("roster.c2")).toHaveTextContent(/Write the release notes/);
    expect(count(h, "agents.list")).toBe(1);
    await h.stop();
  });

  it("keeps the roster for offline reading, dated and read-only", async () => {
    const test = new TestStorage();
    const first = await startData(test);
    scriptReads(first);
    await renderThreadStack(first.data, { route: "Agents", params: PARAMS });
    await first.snapshot(liveWith({ controls: listResult(ROSTER) }));
    expect(screen.getByTestId("roster.c1")).toBeTruthy();
    await first.stop();
    screen.unmount();

    const second = await startData(test);
    await second.disconnect();
    await renderThreadStack(second.data, { route: "Agents", params: PARAMS });
    expect(screen.getByTestId("agents.saved")).toBeTruthy();
    expect(screen.getByTestId("agents.readOnly")).toHaveTextContent(/offline/);
    await act(async () => {
      fireEvent.press(screen.getByText(/^All /));
      await settle();
    });
    expect(screen.getByTestId("roster.c1")).toBeTruthy();
    expect(screen.getByTestId("roster.c2")).toBeTruthy();
    expect(count(second, "agents.list")).toBe(0);
    await second.stop();
  });
});

describe("a child's thread", () => {
  it("opens from the roster and reads a parked child's history without starting a turn", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, { route: "Agents", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    await act(async () => {
      fireEvent.press(screen.getByText(/^All /));
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("roster.c2"));
      await settle();
    });
    expect(await screen.findByText("Output of c2.")).toBeTruthy();
    // The Brief opens the child's conversation.
    expect(screen.getAllByText("Write the notes").length).toBeGreaterThan(0);
    expect(count(h, "agents.output")).toBe(1);
    // Reading is never a write: no turn, steer or anything else was dispatched.
    expect(h.written()).toEqual([]);
    await h.stop();
  });

  it("re-reads on the server's child_history_changed, coalesced, and not per child poll", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, { route: "ChildThread", params: { ...PARAMS, child: "c1" } });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    await advance(0);
    const reads = count(h, "agents.output");
    await advance(ROSTER_POLL_MS * 4);
    expect(count(h, "agents.output")).toBe(reads);
    const changed = (agent_id: string, binding_id = "binding-1") =>
      h.event({ event: "child_history_changed", agent_id, binding_id });
    await changed("c1");
    await changed("c1");
    // Another child, or this child under an earlier session, is not this history.
    await changed("c2");
    await changed("c1", "binding-0");
    await advance(1000);
    expect(count(h, "agents.output")).toBe(reads + 1);
    await h.stop();
  });

  it("steers a running child and starts one turn on a parked child, from separate drafts", async () => {
    const h = await startData();
    scriptReads(h);
    const nav = await renderThreadStack(h.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    h.dispatches.push({
      result: { command: "agents.steer", result: { delivered: true } } as never,
    });
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "check the tests too");
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.send"));
      await settle();
    });
    expect(h.written()).toEqual([
      { command: "agents.steer", thread_id: THREAD, agent_id: "c1", text: "check the tests too" },
    ]);
    expect(screen.getByText("check the tests too")).toBeTruthy();

    // A draft for the parked sibling stays its own.
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "unsent for c1");
      await settle();
    });
    await act(async () => {
      nav.dispatch(
        StackActions.push("ChildThread", { ...PARAMS, child: "c2", binding: "binding-1" }),
      );
      await settle();
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("");
    h.dispatches.push({
      result: { command: "agents.turn", result: { output: null, aborted: false } } as never,
    });
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "write the summary");
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.send"));
      await settle();
    });
    expect(h.written().at(-1)).toEqual({
      command: "agents.turn",
      thread_id: THREAD,
      agent_id: "c2",
      text: "write the summary",
    });
    expect(h.written().filter((command) => command.command === "agents.turn")).toHaveLength(1);
    await act(async () => {
      nav.goBack();
      await settle();
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("unsent for c1");
    await h.stop();
  });

  it("stops a working child only after confirmation", async () => {
    const h = await startData();
    scriptReads(h);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await renderThreadStack(h.data, { route: "ChildThread", params: { ...PARAMS, child: "c1" } });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    await act(async () => {
      fireEvent.press(screen.getByTestId("child.stop"));
      await settle();
    });
    expect(h.written()).toEqual([]);
    const buttons = alert.mock.calls[0]![2]!;
    h.dispatches.push({ result: { command: "agents.kill", result: { killed: true } } as never });
    await act(async () => {
      buttons.find((button) => button.style === "destructive")!.onPress!();
      await settle();
    });
    expect(h.written()).toEqual([{ command: "agents.kill", thread_id: THREAD, agent_id: "c1" }]);

    // Terminated: the row has no controls, and there is no composer.
    const stopped = { ...running, state: "terminated" as const, status: "aborted", live: false };
    await h.event({ event: "subagents", agents: [MAIN, stopped, parked, advisor] });
    expect(screen.queryByTestId("child.stop")).toBeNull();
    expect(screen.queryByTestId("composer.input")).toBeNull();
    expect(screen.getByTestId("child.blocked")).toHaveTextContent(/can't be revived/);
    await h.stop();
  });

  it("offers advisors no composer and no Stop", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, { route: "ChildThread", params: { ...PARAMS, child: "adv" } });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    expect(screen.getByTestId("child.blocked")).toHaveTextContent(/Advisors/);
    expect(screen.queryByTestId("composer.input")).toBeNull();
    expect(screen.queryByTestId("child.stop")).toBeNull();
    await h.stop();
  });

  it("goes read-only when the thread's session is replaced under it", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    expect(screen.getByTestId("child.stop")).toBeTruthy();
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-2" }, 11);
    expect(screen.getByTestId("child.readOnly")).toHaveTextContent(/earlier session/);
    expect(screen.queryByTestId("child.stop")).toBeNull();
    expect(screen.getByTestId("composer.input")).toBeTruthy();
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "late");
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.send"));
      await settle();
    });
    expect(h.written()).toEqual([]);
    await h.stop();
  });

  it("offline, shows the saved transcript with its date and blocks the composer", async () => {
    const test = new TestStorage();
    const first = await startData(test);
    scriptReads(first);
    await renderThreadStack(first.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1" },
    });
    await first.snapshot(liveWith({ controls: listResult(ROSTER) }));
    expect(await screen.findByText("Output of c1.")).toBeTruthy();
    await first.stop();
    screen.unmount();

    const second = await startData(test);
    await second.disconnect();
    await renderThreadStack(second.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1" },
    });
    expect(screen.getByText("Output of c1.")).toBeTruthy();
    expect(screen.getByTestId("child.saved")).toBeTruthy();
    expect(screen.getByTestId("child.readOnly")).toHaveTextContent(/offline/);
    expect(count(second, "agents.output")).toBe(0);
    await second.stop();
  });
});

describe("session replacement and disconnects", () => {
  const grandchild = agentFixture({
    id: "g1",
    agent: "tester",
    parent_id: "c1",
    task: "Run tests",
  });
  const NESTED = [...ROSTER, grandchild];

  it("keeps a deep-linked child's ancestors read-only after the session is replaced", async () => {
    const h = await startData();
    scriptReads(h, NESTED);
    // A deep link: no binding in the route, so the screen holds the first one it sees.
    await renderThreadStack(h.data, { route: "ChildThread", params: { ...PARAMS, child: "g1" } });
    await h.snapshot(liveWith({ controls: listResult(NESTED) }), { binding_id: "binding-1" });
    expect(screen.getByTestId("child.stop")).toBeTruthy();
    await h.snapshot(liveWith({ controls: listResult(NESTED) }), { binding_id: "binding-2" }, 11);
    expect(screen.getByTestId("child.readOnly")).toHaveTextContent(/earlier session/);

    await act(async () => {
      fireEvent.press(screen.getByTestId("child.crumb.c1"));
      await settle();
    });
    expect(screen.getByTestId("child.lineage")).toBeTruthy();
    expect(screen.queryByTestId("child.crumb.c1")).toBeNull();
    expect(screen.getByTestId("child.readOnly")).toHaveTextContent(/earlier session/);
    expect(screen.queryByTestId("child.stop")).toBeNull();
    await h.stop();
  });

  it("keeps an open child readable when the machine drops, without a remount", async () => {
    const h = await startData();
    scriptReads(h);
    await renderThreadStack(h.data, { route: "ChildThread", params: { ...PARAMS, child: "c1" } });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }));
    expect(await screen.findByText("Output of c1.")).toBeTruthy();
    await h.disconnect();
    expect(screen.queryByTestId("child.missing")).toBeNull();
    expect(screen.getByText("Output of c1.")).toBeTruthy();
    expect(screen.getByTestId("child.readOnly")).toHaveTextContent(/offline/);
    await h.stop();
  });

  it("honours a history change that arrives in the same batch as a replacement snapshot", async () => {
    const h = await startData();
    scriptReads(h);
    let version = 0;
    h.reads.set("agents.output", () => ({
      result: {
        command: "agents.output",
        result: outputPage("c1", [["assistant", `Output v${++version}.`, 100, "c1-a1"]]),
      },
    }));
    await renderThreadStack(h.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await h.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    await screen.findByText(/^Output v\d+\.$/);
    const before = version;
    expect(screen.getByText(`Output v${before}.`)).toBeTruthy();
    await h.batch([
      snapshotItem(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-2" }, 11),
      liveItem({ event: "child_history_changed", agent_id: "c1", binding_id: "binding-2" }),
    ]);
    // The new session's history is read at once, and its change notice is not dropped.
    expect(screen.getByText(`Output v${before + 1}.`)).toBeTruthy();
    await advance(1000);
    expect(version).toBe(before + 2);
    expect(screen.getByText(`Output v${before + 2}.`)).toBeTruthy();
    await h.stop();
  });

  it("never shows an earlier session's saved transcript or sends under a new one", async () => {
    const test = new TestStorage();
    const first = await startData(test);
    scriptReads(first);
    await renderThreadStack(first.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await first.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    expect(await screen.findByText("Output of c1.")).toBeTruthy();
    first.dispatches.push({
      result: { command: "agents.steer", result: { delivered: true } } as never,
    });
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "check the tests too");
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.send"));
      await settle();
    });
    expect(screen.getByText("check the tests too")).toBeTruthy();

    // Replaced while open: the history and the phone's sends start over.
    await first.snapshot(
      liveWith({ controls: listResult(ROSTER) }),
      { binding_id: "binding-2" },
      11,
    );
    expect(screen.queryByText("check the tests too")).toBeNull();
    await first.stop();
    screen.unmount();

    // A new session of the same agent id: the saved copy of binding-1 is not its history.
    const second = await startData(test);
    await renderThreadStack(second.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-3" },
    });
    await second.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-3" });
    expect(screen.queryByText("Output of c1.")).toBeNull();
    expect(screen.queryByText("check the tests too")).toBeNull();
    await second.stop();
  });
});

describe("saved child metadata", () => {
  it("restores saved sends even when the live read finishes before the saved copy loads", async () => {
    const test = new TestStorage();
    const first = await startData(test);
    scriptReads(first);
    await renderThreadStack(first.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await first.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    expect(await screen.findByText("Output of c1.")).toBeTruthy();
    first.dispatches.push({
      result: { command: "agents.steer", result: { delivered: true } } as never,
    });
    await act(async () => {
      fireEvent.changeText(screen.getByTestId("composer.input"), "check the tests too");
      await settle();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("composer.send"));
      await settle();
    });
    expect(screen.getByText("check the tests too")).toBeTruthy();
    await first.stop();
    screen.unmount();

    const second = await startData(test);
    scriptReads(second);
    second.reads.set("agents.output", () => ({
      result: {
        command: "agents.output",
        result: outputPage("c1", [["assistant", "Fresh output of c1.", 200, "c1-a2"]]),
      },
    }));
    // Hold the saved-copy lookup until the live read has answered.
    const lookup = Promise.withResolvers<void>();
    const get = second.data.snapshots.get.bind(second.data.snapshots);
    (second.data.snapshots as { get: typeof get }).get = async (machine, key) => {
      if (key.startsWith("agent:")) await lookup.promise;
      return get(machine, key);
    };
    await renderThreadStack(second.data, {
      route: "ChildThread",
      params: { ...PARAMS, child: "c1", binding: "binding-1" },
    });
    await second.snapshot(liveWith({ controls: listResult(ROSTER) }), { binding_id: "binding-1" });
    expect(await screen.findByText("Fresh output of c1.")).toBeTruthy();
    expect(screen.queryByText("check the tests too")).toBeNull();
    await act(async () => {
      lookup.resolve();
      await settle();
    });
    // The phone's earlier send is back, and the fresh pages stay (not the saved copy).
    expect(screen.getByText("check the tests too")).toBeTruthy();
    expect(screen.queryByTestId("child.saved")).toBeNull();
    // What is saved again keeps both: the fresh read and the earlier send.
    const saved = await get<SavedChild>(MACHINE, childKey(THREAD, "c1"));
    expect(saved?.value.pages.map((page) => page.text)).toEqual(["Fresh output of c1."]);
    expect(saved?.value.submissions.map((sent) => sent.text)).toEqual(["check the tests too"]);
    await second.stop();
  });
});

describe("background jobs in the Session sheet", () => {
  const sheet = () => within(screen.getByTestId("session.jobs"));

  it("counts a cancel as done only when the live work list drops the job", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }));
    expect(sheet().getByText("Running build")).toBeTruthy();
    h.dispatches.push({ result: { command: "jobs.cancel", result: { cancelled: true } } });
    await act(async () => {
      fireEvent.press(screen.getByTestId("session.jobs.cancel.j1"));
      await settle();
    });
    expect(h.written()).toEqual([{ command: "jobs.cancel", thread_id: THREAD, job_id: "j1" }]);
    expect(sheet().getByText("Cancelling build")).toBeTruthy();
    await h.event({ event: "work", work: liveWith({ jobs: [] }).work });
    expect(sheet().getByText("Cancelled build")).toBeTruthy();
    await h.stop();
  });

  it("stays uncertain through a dropped connection, then reconciles from the next live snapshot", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }));
    h.dispatches.push({ result: { command: "jobs.cancel", result: { cancelled: true } } });
    await act(async () => {
      fireEvent.press(screen.getByTestId("session.jobs.cancel.j1"));
      await settle();
    });
    await h.disconnect();
    expect(sheet().getByText("Cancel of build not confirmed")).toBeTruthy();
    expect(screen.queryByText("Cancelled build")).toBeNull();
    expect(screen.queryByTestId("session.jobs.cancel.j1")).toBeNull();

    await h.reconnect();
    await h.snapshot(liveWith({ controls: listResult(ROSTER), jobs: [] }), {}, 12);
    expect(sheet().getByText("build ended")).toBeTruthy();
    await h.stop();
  });

  it("times out to not confirmed when the job is still listed, and never claims Cancelled", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }));
    h.dispatches.push({ result: { command: "jobs.cancel", result: { cancelled: true } } });
    await act(async () => {
      fireEvent.press(screen.getByTestId("session.jobs.cancel.j1"));
      await settle();
    });
    await advance(16_000);
    expect(sheet().getByText("Cancel of build not confirmed")).toBeTruthy();
    await h.stop();
  });

  it("refuses offline without dispatching or queueing anything", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    await h.snapshot(liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }));
    await h.disconnect();
    expect(screen.queryByTestId("session.jobs.cancel.j1")).toBeNull();
    expect(screen.getByText("The machine is offline.")).toBeTruthy();
    await h.reconnect();
    expect(h.written()).toEqual([]);
    await h.stop();
  });

  it("never lets another session's Work report settle a cancel, or hide its own jobs", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    await h.snapshot(
      liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }),
      {
        binding_id: "binding-1",
      },
    );
    h.dispatches.push({ result: { command: "jobs.cancel", result: { cancelled: true } } });
    await act(async () => {
      fireEvent.press(screen.getByTestId("session.jobs.cancel.j1"));
      await settle();
    });
    await h.disconnect();
    expect(sheet().getByText("Cancel of build not confirmed")).toBeTruthy();

    await h.reconnect();
    await h.snapshot(
      liveWith({ controls: listResult(ROSTER), jobs: [] }),
      { binding_id: "binding-2" },
      12,
    );
    expect(screen.queryByText("build ended")).toBeNull();
    expect(screen.queryByText("Cancelled build")).toBeNull();
    // The new session's own job with the same id is running and cancellable.
    await h.snapshot(
      liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] }),
      { binding_id: "binding-2" },
      13,
    );
    expect(sheet().getByText("Running build")).toBeTruthy();
    expect(screen.getByTestId("session.jobs.cancel.j1")).toBeTruthy();
    await h.stop();
  });

  it("settles a cancel against its own session when the session changes before the answer", async () => {
    const h = await startData();
    await renderThreadStack(h.data, { route: "SessionSheet", params: PARAMS });
    const listed = liveWith({ controls: listResult(ROSTER), jobs: [jobFixture("j1", "build")] });
    await h.snapshot(listed, { binding_id: "binding-1" });
    // The bridge answers only after the thread moved to another session.
    const answer = Promise.withResolvers<void>();
    const dispatch = h.double.dispatchResult;
    h.double.dispatchResult = async () => {
      await answer.promise;
      return dispatch();
    };
    h.dispatches.push({ result: { command: "jobs.cancel", result: { cancelled: true } } });
    await act(async () => {
      fireEvent.press(screen.getByTestId("session.jobs.cancel.j1"));
      await settle();
    });
    await h.snapshot(
      liveWith({ controls: listResult(ROSTER), jobs: [] }),
      { binding_id: "binding-2" },
      11,
    );
    await act(async () => {
      answer.resolve();
      await settle();
    });
    expect(h.written()).toEqual([{ command: "jobs.cancel", thread_id: THREAD, job_id: "j1" }]);
    // Back on binding-1: its own Work still lists the job, so the cancel waits for cleanup.
    await h.snapshot(listed, { binding_id: "binding-1" }, 12);
    expect(sheet().getByText("Cancelling build")).toBeTruthy();
    expect(screen.queryByText("Cancelled build")).toBeNull();
    await h.stop();
  });
});
