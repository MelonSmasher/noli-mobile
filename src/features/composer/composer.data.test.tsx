import type { StatusSnapshot } from "../../../modules/noli-runtime";
import { createFacadeClient } from "../../../modules/noli-runtime/src/client";
import { contextReferenceSource } from "@melonsmasher/noli-presentation/composer";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { AppData, AppDataContext } from "../../data";
import type { Clock } from "../../data/observable";
import { FacadeDouble } from "../../data/testing/facade-double";
import { IDLE_LIVE, snapshot, threadSummary } from "../../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../../storage/testing/harness";
import { CHANGED_MESSAGE } from "./submit";
import { renderComposer } from "./testing/render";
import type { Storage } from "../../storage/storage";
import { ThreadComposer } from "./ThreadComposer";
import {
  INSERT_CANCELLED,
  INSERT_CHANGED,
  INSERT_DEADLINE_MS,
  INSERT_UNREACHABLE,
  useComposerInsert,
} from "./useComposerPort";

/*
 * The composer over the real data layer: AppData on SQLite (node driver)
 * with the facade double standing in for the native module, so drafts,
 * journal admission and the thread stream are the production code paths.
 */

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);

const MAC = "mac";

class TestClock extends ManualScheduler implements Clock {
  /** While set, frames wait for `runFrames` (a device's requestAnimationFrame). */
  deferFrames = false;
  private readonly frames: (() => void)[] = [];

  frame(callback: () => void): void {
    if (this.deferFrames) this.frames.push(callback);
    else callback();
  }

  runFrames(): void {
    for (const callback of this.frames.splice(0)) callback();
  }
}

const storages: TestStorage[] = [];
afterAll(() => {
  for (const test of storages) test.dispose();
});

async function start(
  test: TestStorage,
  double: FacadeDouble,
  opened: (storage: Storage) => void = () => undefined,
) {
  const clock = new TestClock();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => {
      const storage = await test.open();
      opened(storage);
      return { storage, discarded: null };
    },
    clock,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  await data.start();
  await settle();
  return { data, clock };
}

async function mount(data: AppData) {
  const view = await renderComposer(
    <AppDataContext.Provider value={data}>
      <ThreadComposer machineId={MAC} threadId="t1" childId={null} />
    </AppDataContext.Provider>,
  );
  await act(settle);
  return view;
}

const input = () => screen.getByTestId("composer.input");

/** The thread's stream opens on mount; this gives it a snapshot at `revision`. */
async function loadThread(double: FacadeDouble, revision: number) {
  const stream = double.latest("thread", "t1");
  double.send(stream, "thread", [snapshot(threadSummary("t1", revision), [], revision)], revision);
  await act(settle);
  return stream;
}

const admits = (double: FacadeDouble) => double.calls.filter((call) => call.kind === "admit");

describe("composer on the data layer", () => {
  it("keeps the draft across a relaunch (saved to SQLite, read back by a new AppData)", async () => {
    const test = new TestStorage();
    storages.push(test);
    const first = await start(test, new FacadeDouble());
    const view = await mount(first.data);
    await fireEvent.changeText(input(), "half a thought");
    await act(() => first.clock.advance(600));
    await view.unmount();
    await first.data.stop();

    const second = await start(test, new FacadeDouble());
    await mount(second.data);
    expect(input().props.value).toBe("half a thought");
    await second.data.stop();
  });

  it("sends without a whole-thread revision precondition", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const { data } = await start(test, double);
    await mount(data);
    await loadThread(double, 10);
    await fireEvent.changeText(input(), "go");
    await fireEvent.press(screen.getByTestId("composer.send"));
    await act(settle);
    const [admit] = admits(double);
    expect(admit?.payload).toMatchObject({ command: { command: "turns.send", text: "go" } });
    expect((admit!.payload as { expected: unknown }).expected).toBeNull();
    await data.stop();
  });

  it("applies an OMP editor_text event to the root draft", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const { data } = await start(test, double);
    await mount(data);
    const stream = await loadThread(double, 3);
    double.send(stream, "thread", [
      { type: "live", event: { event: "editor_text", text: "from OMP" } },
    ]);
    await act(settle);
    expect(input().props.value).toBe("from OMP");
    await data.stop();
  });

  it("never sends or clears text typed while live references are prepared", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const prepare = Promise.withResolvers<string>();
    const call = double.native.call;
    double.native.call = (machine, json) =>
      JSON.parse(json).command.command === "context.reference_prepare"
        ? prepare.promise
        : call(machine, json);
    const { data } = await start(test, double);
    await mount(data);
    await loadThread(double, 3);
    const chip = contextReferenceSource({
      version: 1,
      kind: "thread",
      label: "Other",
      mode: "live",
      text: "Thread: Other",
      source: { machineId: "m2", serverId: "s2", threadId: "t2" },
    });
    // The chip is part of the draft's source; the editor shows the prose.
    const key = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
    await act(async () => data.draft(MAC, key).setText(`look ${chip}`));
    expect(input().props.value).toBe("look");
    await fireEvent.press(screen.getByTestId("composer.send"));
    // Preparation is pending; the user keeps typing.
    await fireEvent.changeText(input(), "look again");
    await act(async () => {
      prepare.reject(
        Object.assign(new Error('{"class":"capability","code":"x","message":"old server"}'), {
          code: "client_error",
        }),
      );
      await settle();
    });
    expect(admits(double)).toEqual([]);
    expect(input().props.value).toBe("look again");
    expect(screen.getByText(CHANGED_MESSAGE)).toBeTruthy();
    await data.stop();
  });

  it("stays read-only while a saved draft loads, so typing never replaces it", async () => {
    const test = new TestStorage();
    storages.push(test);
    const first = await start(test, new FacadeDouble());
    const key = { kind: "thread", threadId: "t1", bindingId: null, childId: null } as const;
    await act(async () => first.data.draft(MAC, key).setText("saved text"));
    await act(() => first.clock.advance(600));
    await first.data.stop();

    const gate = Promise.withResolvers<void>();
    const second = await start(test, new FacadeDouble(), (storage) => {
      const load = storage.drafts.load.bind(storage.drafts);
      storage.drafts.load = async (...args) => {
        await gate.promise;
        return load(...args);
      };
    });
    await mount(second.data);
    expect(input().props.editable).toBe(false);
    await fireEvent.changeText(input(), "typed while loading");
    await act(async () => {
      gate.resolve();
      await settle();
    });
    expect(input().props.value).toBe("saved text");
    await act(() => second.clock.advance(600));
    expect(second.data.draft(MAC, key).state.peek()?.text).toBe("saved text");
    await second.data.stop();
  });

  it("applies editor_text to the binding of a snapshot earlier in the same batch", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const { data } = await start(test, double);
    await mount(data);
    const stream = double.latest("thread", "t1");
    double.send(
      stream,
      "thread",
      [
        snapshot(threadSummary("t1", 3), [], 3),
        { type: "live", event: { event: "editor_text", text: "from OMP" } },
      ],
      3,
    );
    await act(settle);
    expect(input().props.value).toBe("from OMP");
    await data.stop();
  });

  it("inserts context into a conversation that has no saved draft yet", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const { data } = await start(test, double);
    let insert:
      ((reference: Parameters<ReturnType<typeof useComposerInsert>>[0]) => Promise<void>) | null =
      null;
    function Inserter() {
      insert = useComposerInsert(MAC, "t1", null);
      return null;
    }
    await renderComposer(
      <AppDataContext.Provider value={data}>
        <Inserter />
        <ThreadComposer machineId={MAC} threadId="t1" childId={null} />
      </AppDataContext.Provider>,
    );
    await act(settle);
    // Inserted while the thread is still connecting (nothing cached): the
    // draft is chosen once the thread, and so its binding, is known.
    let inserted = false;
    void insert!({
      version: 1,
      kind: "terminal",
      label: "Terminal output",
      mode: "captured",
      text: "ok",
      source: {},
    }).then(() => (inserted = true));
    await act(settle);
    expect(inserted).toBe(false);
    await loadThread(double, 10);
    await act(settle);
    expect(inserted).toBe(true);
    expect(screen.getByText("Terminal output")).toBeTruthy();
    const bound = data.draft(MAC, {
      kind: "thread",
      threadId: "t1",
      bindingId: threadSummary("t1", 10).binding_id ?? null,
      childId: null,
    });
    expect(bound.state.peek()?.text).toContain("[Terminal output](");
    await data.stop();
  });

  describe("an insert that cannot learn the conversation's draft", () => {
    const REFERENCE = {
      version: 1,
      kind: "terminal",
      label: "Terminal output",
      mode: "captured",
      text: "ok",
      source: {},
    } as const;

    /** Mounts only an inserting screen (no composer holds the thread) and starts one insert. */
    async function insertAlone(data: AppData, clock: Clock) {
      let insert: ReturnType<typeof useComposerInsert> | null = null;
      function Inserter() {
        insert = useComposerInsert(MAC, "t1", null, clock);
        return null;
      }
      await renderComposer(
        <AppDataContext.Provider value={data}>
          <Inserter />
        </AppDataContext.Provider>,
      );
      await act(settle);
      const outcome: { error: Error | null; done: boolean } = { error: null, done: false };
      void insert!(REFERENCE).then(
        () => (outcome.done = true),
        (error: Error) => (outcome.error = error),
      );
      await act(settle);
      return outcome;
    }

    const refs = (data: AppData) =>
      (data.existingSlot(MAC, "thread/t1") as unknown as { refs: number } | null)?.refs ?? 0;

    async function expectDeadline(
      data: AppData,
      clock: TestClock,
      outcome: { error: Error | null; done: boolean },
    ) {
      expect(outcome).toEqual({ error: null, done: false });
      expect(refs(data)).toBe(1);
      await act(() => clock.advance(INSERT_DEADLINE_MS - 1));
      expect(outcome).toEqual({ error: null, done: false });
      await act(() => clock.advance(1));
      expect(outcome.done).toBe(false);
      expect(outcome.error?.message).toBe(INSERT_UNREACHABLE);
      expect(refs(data)).toBe(0);
    }

    it("rejects at the deadline and releases the thread when its stream never opens", async () => {
      const test = new TestStorage();
      storages.push(test);
      const double = new FacadeDouble();
      double.native.openStream = () => new Promise<string>(() => undefined);
      const { data, clock } = await start(test, double);
      const outcome = await insertAlone(data, clock);
      expect(double.opens).toHaveLength(0);
      await expectDeadline(data, clock, outcome);
      await data.stop();
    });

    it("rejects at the deadline and closes the stream when it opens but sends no state", async () => {
      const test = new TestStorage();
      storages.push(test);
      const double = new FacadeDouble();
      const { data, clock } = await start(test, double);
      const outcome = await insertAlone(data, clock);
      const stream = double.latest("thread", "t1");
      expect(double.closes).not.toContain(stream);
      await expectDeadline(data, clock, outcome);
      await act(settle);
      expect(double.closes).toContain(stream);
      await data.stop();
    });
  });

  describe("an insert whose draft is still loading from the store", () => {
    const REFERENCE = {
      version: 1,
      kind: "terminal",
      label: "Terminal output",
      mode: "captured",
      text: "ok",
      source: {},
    } as const;
    const BOUND = {
      kind: "thread",
      threadId: "t1",
      bindingId: threadSummary("t1", 10).binding_id ?? null,
      childId: null,
    } as const;

    /**
     * An inserting screen alone; the thread answers with its binding, and the
     * bound draft's store read waits until `release` is called.
     */
    async function stalledInsert() {
      const test = new TestStorage();
      storages.push(test);
      const double = new FacadeDouble();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const { data, clock } = await start(test, double, (storage) => {
        const load = storage.drafts.load.bind(storage.drafts);
        storage.drafts.load = async (ns, key) => {
          if (key.kind === "thread" && key.bindingId === BOUND.bindingId) await gate;
          return load(ns, key);
        };
      });
      let insert: ReturnType<typeof useComposerInsert> | null = null;
      function Inserter() {
        insert = useComposerInsert(MAC, "t1", null, clock);
        return null;
      }
      const view = await renderComposer(
        <AppDataContext.Provider value={data}>
          <Inserter />
        </AppDataContext.Provider>,
      );
      await act(settle);
      const outcome = { resolved: 0, rejected: [] as string[] };
      const run = () =>
        void insert!(REFERENCE).then(
          () => outcome.resolved++,
          (error: Error) => outcome.rejected.push(error.message),
        );
      return { data, double, clock, view, outcome, run, release: () => release() };
    }

    /** Listeners on the bound draft's `loaded` (the handle is retained by AppData). */
    const loadedListeners = (data: AppData) =>
      (data.draft(MAC, BOUND).loaded as unknown as { listeners: Set<unknown> }).listeners.size;
    const boundText = (data: AppData) => data.draft(MAC, BOUND).state.peek()?.text ?? "";

    async function startWaiting(insert: Awaited<ReturnType<typeof stalledInsert>>) {
      insert.run();
      await act(settle);
      await loadThread(insert.double, 10);
      expect(insert.data.draft(MAC, BOUND).loaded.peek()).toBe(false);
      expect(loadedListeners(insert.data)).toBe(1);
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [] });
    }

    it("drops its draft listener when the deadline passes during the read", async () => {
      const insert = await stalledInsert();
      await startWaiting(insert);
      await act(() => insert.clock.advance(INSERT_DEADLINE_MS));
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_UNREACHABLE] });
      expect(loadedListeners(insert.data)).toBe(0);
      // The read finishing later writes nothing.
      insert.release();
      await act(settle);
      expect(insert.data.draft(MAC, BOUND).loaded.peek()).toBe(true);
      expect(boundText(insert.data)).toBe("");
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_UNREACHABLE] });
      await insert.data.stop();
    });

    it("drops its draft listener and writes nothing when the screen unmounts during the read", async () => {
      const insert = await stalledInsert();
      await startWaiting(insert);
      // The inserting screen goes away (the providers stay mounted).
      await act(async () => {
        insert.view.rerender(
          <AppDataContext.Provider value={insert.data}>{null}</AppDataContext.Provider>,
        );
        await settle();
      });
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_CANCELLED] });
      expect(loadedListeners(insert.data)).toBe(0);
      insert.release();
      await act(settle);
      expect(insert.data.draft(MAC, BOUND).loaded.peek()).toBe(true);
      expect(boundText(insert.data)).toBe("");
      await act(() => insert.clock.advance(INSERT_DEADLINE_MS));
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_CANCELLED] });
      await insert.data.stop();
    });

    it("settles once when the read finishes at the deadline's tick, just before it", async () => {
      const insert = await stalledInsert();
      // Due at the same time as the deadline, and ordered ahead of it.
      insert.clock.setTimeout(insert.release, INSERT_DEADLINE_MS);
      await startWaiting(insert);
      await act(() => insert.clock.advance(INSERT_DEADLINE_MS));
      expect(insert.outcome).toEqual({ resolved: 1, rejected: [] });
      expect(boundText(insert.data)).toContain("[Terminal output](");
      expect(loadedListeners(insert.data)).toBe(0);
      await act(() => insert.clock.advance(INSERT_DEADLINE_MS));
      expect(insert.outcome).toEqual({ resolved: 1, rejected: [] });
      await insert.data.stop();
    });

    it("settles once when the read finishes at the deadline's tick, just after it", async () => {
      const insert = await stalledInsert();
      await startWaiting(insert);
      // Due at the same time as the deadline, and ordered behind it.
      insert.clock.setTimeout(insert.release, INSERT_DEADLINE_MS - insert.clock.now());
      await act(() => insert.clock.advance(INSERT_DEADLINE_MS));
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_UNREACHABLE] });
      expect(insert.data.draft(MAC, BOUND).loaded.peek()).toBe(true);
      expect(boundText(insert.data)).toBe("");
      expect(loadedListeners(insert.data)).toBe(0);
      await insert.data.stop();
    });

    it("rejects and writes nothing when the thread moves to another binding during the read", async () => {
      const insert = await stalledInsert();
      await startWaiting(insert);
      // The thread is bound anew (another session) while the first binding's draft loads.
      const rebound = { ...threadSummary("t1", 11), binding_id: "binding-2" };
      await act(async () => {
        insert.double.send(
          insert.double.latest("thread", "t1"),
          "thread",
          [snapshot(rebound, [], 11)],
          11,
        );
        await settle();
      });
      insert.release();
      await act(settle);
      expect(insert.outcome).toEqual({ resolved: 0, rejected: [INSERT_CHANGED] });
      expect(boundText(insert.data)).toBe("");
      const other = insert.data.draft(MAC, { ...BOUND, bindingId: "binding-2" });
      expect(other.state.peek()?.text ?? "").toBe("");
      expect(loadedListeners(insert.data)).toBe(0);
      await insert.data.stop();
    });
  });

  it("keeps fast typing whole while the draft publishes once a frame", async () => {
    const test = new TestStorage();
    storages.push(test);
    const double = new FacadeDouble();
    const { data, clock } = await start(test, double);
    await mount(data);
    await loadThread(double, 10);
    clock.deferFrames = true;
    // Kept short so a loaded CI host stays far inside Jest's timeout: each
    // keystroke renders the whole composer over the real AppData. The race
    // only needs keystrokes landing between the draft's frame-batched
    // publishes, across a line break.
    const lines = "drive test line 1\ndrive test line 2";
    // Three keystrokes at a time reach the native input before React renders,
    // as when typing fast on a device: the editor must show the newest.
    for (let index = 3; index <= lines.length; index += 3) {
      await act(async () => {
        for (let at = index - 2; at <= index; at++) input().props.onChangeText(lines.slice(0, at));
      });
      expect(input().props.value).toBe(lines.slice(0, index));
      // Anything else that re-renders the editor (here a caret move) keeps the newest text.
      await fireEvent(input(), "selectionChange", {
        nativeEvent: { selection: { start: index, end: index } },
      });
      expect(input().props.value).toBe(lines.slice(0, index));
      // A frame every other burst publishes the draft; between frames keystrokes keep coming.
      if (index % 6 === 0) await act(async () => clock.runFrames());
      expect(input().props.value).toBe(lines.slice(0, index));
    }
    expect(lines.length % 3).toBe(2);
    await act(async () => {
      input().props.onChangeText(lines.slice(0, -1));
      input().props.onChangeText(lines);
      clock.runFrames();
    });
    expect(input().props.value).toBe(lines);
    await act(() => clock.advance(600));
    const saved = data.draft(MAC, {
      kind: "thread",
      threadId: "t1",
      bindingId: threadSummary("t1", 10).binding_id ?? null,
      childId: null,
    });
    expect(saved.state.peek()?.text).toBe(lines);
    await data.stop();
  });

  describe("outside edits while typing races the draft's publish", () => {
    async function typingSetup(saved: string | null) {
      const test = new TestStorage();
      storages.push(test);
      const double = new FacadeDouble();
      const { data, clock } = await start(test, double);
      await mount(data);
      const stream = await loadThread(double, 10);
      if (saved !== null) {
        await fireEvent.changeText(input(), saved);
        await act(settle);
      }
      clock.deferFrames = true;
      const editorText = async (text: string) => {
        await act(async () => {
          double.send(stream, "thread", [{ type: "live", event: { event: "editor_text", text } }]);
          await settle();
        });
      };
      return { data, clock, editorText };
    }

    it("applies an OMP clear whose text matches an earlier deletion", async () => {
      const { data, clock, editorText } = await typingSetup("saved");
      // Delete to "", then type "new" before the draft publishes again.
      await fireEvent.changeText(input(), "");
      for (const text of ["n", "ne", "new"]) await fireEvent.changeText(input(), text);
      expect(input().props.value).toBe("new");
      await editorText("");
      await act(async () => clock.runFrames());
      expect(input().props.value).toBe("");
      await data.stop();
    });

    it("never shows an outside version that typing superseded between its publish and render", async () => {
      const { data, clock, editorText } = await typingSetup("a");
      const stored = () =>
        data
          .draft(MAC, {
            kind: "thread",
            threadId: "t1",
            bindingId: threadSummary("t1", 10).binding_id ?? null,
            childId: null,
          })
          .state.peek()?.text;
      // OMP replaces the text with B (staged until the next frame).
      await editorText("B from OMP");
      expect(input().props.value).toBe("a");
      await act(async () => {
        // B publishes; before React renders it, a keystroke writes C on the native text.
        clock.runFrames();
        input().props.onChangeText("aC");
      });
      // B rendered: C, typed after it reached the store, stays.
      expect(stored()).toBe("aC");
      expect(input().props.value).toBe("aC");
      // C's own publication.
      await act(async () => clock.runFrames());
      expect(stored()).toBe("aC");
      expect(input().props.value).toBe("aC");
      // The next keystroke builds on what both show.
      await fireEvent.changeText(input(), "aCD");
      await act(async () => clock.runFrames());
      expect(stored()).toBe("aCD");
      expect(input().props.value).toBe("aCD");
      await data.stop();
    });

    it("applies an OMP clear when the published text was already empty", async () => {
      const { data, clock, editorText } = await typingSetup(null);
      for (const text of ["a", "ab", "abc"]) await fireEvent.changeText(input(), text);
      await editorText("");
      await act(async () => clock.runFrames());
      expect(input().props.value).toBe("");
      // Typing goes on from the cleared text.
      await fireEvent.changeText(input(), "x");
      await act(async () => clock.runFrames());
      expect(input().props.value).toBe("x");
      await data.stop();
    });
  });

  describe("session controls mid-thread", () => {
    const CATALOG = {
      models: [
        {
          id: "anthropic/opus",
          name: "Opus",
          provider: "anthropic",
          reasoning: true,
          thinking_levels: ["low", "high", "xhigh"],
          context_window: 200_000,
        },
        {
          id: "anthropic/sonnet",
          name: "Sonnet",
          provider: "anthropic",
          reasoning: true,
          thinking_levels: ["low", "medium"],
          context_window: 200_000,
        },
      ],
      roles: [{ name: "default", model: "anthropic/opus" }],
      favorites: [],
      refreshing: false,
      fetched_ms: 1,
      default_effort: "high",
      auto_model_enabled: true,
    };
    const live = (activity: "running" | "idle") => ({
      ...IDLE_LIVE,
      capabilities: [...IDLE_LIVE.capabilities, "model_switch", "thinking_levels"],
      session: { activity, model: { id: "anthropic/opus", name: "Opus" }, thinking: "high" },
    });
    const settings = {
      approval: "agent_default",
      model: "anthropic/opus",
      thinking: "high",
    } as const;

    /** Session commands the journal admitted, in order. */
    const sessionCommands = (double: FacadeDouble) =>
      admits(double)
        .map((call) => (call.payload as { command: { command: string } }).command)
        .filter((command) => command.command.startsWith("session."));

    it("changes effort while a turn runs and the model after it ends, through the journal", async () => {
      const test = new TestStorage();
      storages.push(test);
      const double = new FacadeDouble();
      const answers: string[] = [];
      double.dispatchResult = async () => JSON.stringify({ command: answers.shift() });
      const { data } = await start(test, double);
      await mount(data);
      await act(async () => {
        double.send(double.latest("server"), "server" as never, [
          { server_id: "srv-1", model_catalogs: { default: CATALOG }, agents: [] } as never,
        ]);
        await settle();
      });
      const stream = double.latest("thread", "t1");
      await act(async () => {
        double.send(
          stream,
          "thread",
          [
            snapshot(threadSummary("t1", 10, { activity: "running", settings }), [], 10),
            { type: "live_state", live: live("running") } as never,
          ],
          10,
        );
        await settle();
      });
      // A turn is running: effort and model stay changeable (desktop SessionControls).
      expect(screen.getByTestId("composer.stop")).toBeTruthy();
      expect(screen.getByTestId("composer.session.effort").props.accessibilityState).toMatchObject({
        disabled: false,
      });
      answers.push("session.set_thinking");
      await fireEvent.press(screen.getByTestId("composer.session.effort"));
      await fireEvent.press(screen.getByTestId("composer.session.effort.low"));
      await act(settle);
      expect(sessionCommands(double)).toEqual([
        { command: "session.set_thinking", thread_id: "t1", level: "low" },
      ]);
      expect(double.calls.filter((call) => call.kind === "dispatch")).toHaveLength(1);

      // The turn ends; the server reports the new effort.
      await act(async () => {
        double.send(
          stream,
          "thread",
          [
            snapshot(
              threadSummary("t1", 11, {
                activity: "idle",
                settings: { ...settings, thinking: "low" },
              }),
              [],
              11,
            ),
            { type: "live_state", live: live("idle") } as never,
          ],
          11,
        );
        await settle();
      });
      expect(screen.queryByTestId("composer.stop")).toBeNull();
      expect(screen.getByTestId("composer.session.effort").props.accessibilityLabel).toBe(
        "Effort level: Low",
      );
      answers.push("session.set_model");
      await fireEvent.press(screen.getByTestId("composer.session.model"));
      await fireEvent.changeText(screen.getByLabelText("Search models"), "sonnet");
      await fireEvent.press(screen.getByTestId("composer.session.model.anthropic/sonnet"));
      await act(settle);
      expect(sessionCommands(double)).toEqual([
        { command: "session.set_thinking", thread_id: "t1", level: "low" },
        { command: "session.set_model", thread_id: "t1", model: "anthropic/sonnet" },
      ]);
      expect(screen.queryByTestId("composer.session.error")).toBeNull();
      await data.stop();
    });
  });
});
