import type {
  LiveState,
  TimelineItem,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import { observeProgress } from "@melonsmasher/noli-presentation/timeline";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { AppState, StyleSheet } from "react-native";

import { sendToChild, type ChildTarget } from "../child";
import { fakePort, liveFixture, threadFixture } from "../testing/fake-port";
import { renderComposer } from "../testing/render";
import { ComposerSurface } from "../ThreadComposer";
import { elapsedClock, ElapsedVisible, nextElapsedChange } from "./elapsed-clock";
import { SettlingBanner } from "./SettlingBanner";
import { taskDismissal, TodoDock } from "./TodoDock";

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);
jest.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));

// Counts the composer's icon renders: the settling banner's icons re-render
// only when the banner does.
let mockIconRenders = 0;
jest.mock("../icons", () => {
  const actual = jest.requireActual<typeof import("../icons")>("../icons");
  return {
    ...actual,
    ComposerIcon: (props: Parameters<typeof actual.ComposerIcon>[0]) => {
      mockIconRenders++;
      return actual.ComposerIcon(props);
    },
  };
});

const todos = (status: "in_progress" | "completed") =>
  liveFixture({
    session: {
      activity: "idle",
      todo_phases: [{ name: "Build", tasks: [{ content: "Write tests", status }] }],
    },
  } as unknown as Partial<LiveState>);

describe("TodoDock", () => {
  it("dismisses the binding's task list durably", async () => {
    const port = fakePort({ live: todos("in_progress") });
    await renderComposer(<TodoDock port={port} />);
    expect(screen.getByText("Write tests")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("composer.todo.dismiss"));
    expect(port.mutations).toEqual([
      {
        command: "threads.dismiss_tasks",
        thread_id: "t1",
        binding_id: "b1",
        tasks: [{ phase: "Build", text: "Write tests" }],
      },
    ]);
  });

  it("cannot dismiss offline", async () => {
    await renderComposer(
      <TodoDock port={fakePort({ online: false, live: todos("in_progress") })} />,
    );
    expect(screen.getByTestId("composer.todo.dismiss").props.accessibilityState.disabled).toBe(
      true,
    );
  });

  it("hides a list already dismissed for this binding", async () => {
    const thread = threadFixture({
      presentation: {
        dismissed_task_lists: [
          { binding_id: "b1", tasks: [{ phase: "Build", text: "Write tests" }] },
        ],
      },
    });
    await renderComposer(<TodoDock port={fakePort({ thread, live: todos("in_progress") })} />);
    expect(screen.queryByTestId("composer.todo")).toBeNull();
  });

  it("auto-dismisses a finished list after the machine's delay", async () => {
    jest.useFakeTimers();
    const remaining = jest.spyOn(taskDismissal, "remaining").mockReturnValue(120_000);
    const port = fakePort({ live: todos("completed") });
    await renderComposer(<TodoDock port={port} />);
    expect(port.mutations).toEqual([]);
    await act(async () => {
      jest.advanceTimersByTime(120_000);
    });
    expect(port.mutations.map((command) => command.command)).toEqual(["threads.dismiss_tasks"]);
    remaining.mockRestore();
    jest.useRealTimers();
  });
});

describe("SettlingBanner", () => {
  const settling = liveFixture({
    capabilities: ["interrupt"],
    work: {
      jobs: [{ id: "j1", label: "bun test", kind: "bash", started_ms: 1 }],
      streaming: false,
      settled: false,
    },
    agent_controls: { agents: [], capabilities: { "work.cancel": { available: true } } },
  } as unknown as Partial<LiveState>);

  it("starts collapsed to its one-line summary, as on desktop", async () => {
    const port = fakePort({ thread: threadFixture({ activity: "settling" }), live: settling });
    await renderComposer(<SettlingBanner port={port} />);
    expect(screen.getByTestId("composer.settling.toggle").props.accessibilityState.expanded).toBe(
      false,
    );
    expect(screen.queryByTestId("composer.settling.stop.j1")).toBeNull();
    expect(screen.queryByLabelText("Stop agent")).toBeNull();
  });

  it("stops one background job, or the whole agent", async () => {
    const port = fakePort({ thread: threadFixture({ activity: "settling" }), live: settling });
    await renderComposer(<SettlingBanner port={port} />);
    await fireEvent.press(screen.getByTestId("composer.settling.toggle"));
    await fireEvent.press(screen.getByTestId("composer.settling.stop.j1"));
    await fireEvent.press(screen.getByLabelText("Stop agent"));
    expect(port.mutations.at(-1)).toEqual({ command: "turns.interrupt", thread_id: "t1" });
    expect(port.mutations[0]).toEqual({ command: "jobs.cancel", thread_id: "t1", job_id: "j1" });
  });

  it("cancels an agent's pending finish", async () => {
    const thread = threadFixture({
      pending_finish: {
        action: "settle",
        binding_id: "b1",
        generation: 1,
        request_id: "f1",
        requested_ms: 1,
        session_id: "s",
      } as never,
    });
    const port = fakePort({ thread });
    await renderComposer(<SettlingBanner port={port} />);
    await fireEvent.press(screen.getByTestId("composer.settling.cancelFinish"));
    expect(port.mutations).toEqual([
      { command: "threads.cancel_finish", thread_id: "t1", request_id: "f1" },
    ]);
  });
});

describe("SettlingBanner's elapsed times (the time must not flash)", () => {
  /** A settling thread whose last progress was `quietMs` before this phone received it. */
  /**
   * A settling thread whose last progress was `quietMs` before this phone
   * received it; received now, as the data layer records it (ThreadSlot.envelope).
   */
  const quietLive = (quietMs: number, work: object = { jobs: [], queued: 1, hidden_queued: 0 }) =>
    received(
      liveFixture({
        capabilities: ["interrupt"],
        progress_ms: 1_000,
        progress_observed_ms: 1_000 + quietMs,
        work: { streaming: false, settled: false, ...work },
      } as unknown as Partial<LiveState>),
    );
  const received = (live: LiveState) => {
    observeProgress(live, performance.now());
    return live;
  };
  const portFor = (live: LiveState) =>
    fakePort({ thread: threadFixture({ activity: "settling" }), live });
  const quiet = () => screen.getByTestId("composer.settling.quiet").props.children as string;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("keeps the time and the attention tone through a live update", async () => {
    const first = quietLive(6 * 60_000);
    const view = await renderComposer(<SettlingBanner port={portFor(first)} />);
    expect(quiet()).toBe("6m 0s since progress");
    expect(screen.getByText("Needs attention")).toBeTruthy();
    const tone = () => StyleSheet.flatten(screen.getByTestId("composer.settling").props.style);
    const warn = tone().backgroundColor;
    // The stream publishes a new live state with the same progress: no frame without them.
    await view.rerender(<SettlingBanner port={portFor(received({ ...first }))} />);
    expect(quiet()).toBe("6m 0s since progress");
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(tone().backgroundColor).toBe(warn);
  });

  it("ticks only its time text: the dock stays mounted and the banner doesn't re-render", async () => {
    await renderComposer(<SettlingBanner port={portFor(quietLive(65_000))} />);
    const dock = screen.getByTestId("composer.settling");
    const text = screen.getByTestId("composer.settling.quiet");
    expect(quiet()).toBe("1m 5s since progress");
    expect(StyleSheet.flatten(text.props.style).fontVariant).toEqual(["tabular-nums"]);
    const icons = mockIconRenders;
    await act(async () => {
      jest.advanceTimersByTime(3_000);
    });
    expect(quiet()).toBe("1m 8s since progress");
    expect(screen.getByTestId("composer.settling")).toBe(dock);
    expect(screen.getByTestId("composer.settling.quiet")).toBe(text);
    expect(mockIconRenders).toBe(icons);
  });

  it("updates each second under an hour and each minute after", async () => {
    expect([0, 1_500, 59_999, 3_599_999].map(nextElapsedChange)).toEqual([1_000, 500, 1, 1]);
    expect([3_600_000, 3_630_500, 7_259_999].map(nextElapsedChange)).toEqual([60_000, 29_500, 1]);
    await renderComposer(<SettlingBanner port={portFor(quietLive(59 * 60_000 + 58_000))} />);
    expect(quiet()).toBe("59m 58s since progress");
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(quiet()).toBe("59m 59s since progress");
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(quiet()).toBe("1h 0m since progress");
    // Past the hour the text changes once a minute.
    await act(async () => {
      jest.advanceTimersByTime(59_999);
    });
    expect(quiet()).toBe("1h 0m since progress");
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(quiet()).toBe("1h 1m since progress");
  });

  it("still turns to Needs attention when the quiet period reaches five minutes", async () => {
    await renderComposer(<SettlingBanner port={portFor(quietLive(5 * 60_000 - 2_000))} />);
    expect(screen.queryByText("Needs attention")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(2_000);
    });
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(quiet()).toBe("5m 0s since progress");
  });
});

describe("SettlingBanner past its deadline, and the shared elapsed clock", () => {
  const job = (id: string, startedMs: number) => ({
    id,
    label: `job ${id}`,
    kind: "bash",
    started_ms: startedMs,
  });
  const settlingWith = (jobs: object[], extra: object = {}) => {
    const live = liveFixture({
      capabilities: ["interrupt"],
      work: { jobs, streaming: false, settled: false, queued: 0, hidden_queued: 0 },
      agent_controls: { agents: [], capabilities: { "work.cancel": { available: true } } },
      ...extra,
    } as unknown as Partial<LiveState>);
    observeProgress(live, performance.now());
    return live;
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("shows Needs attention when it appears after the quiet period already passed five minutes", async () => {
    // Queued input, quiet for four minutes on receipt; the thread isn't settling yet.
    const live = settlingWith([], {
      progress_ms: 1_000,
      progress_observed_ms: 1_000 + 4 * 60_000,
      work: { jobs: [], streaming: false, settled: false, queued: 1, hidden_queued: 0 },
    });
    const view = await renderComposer(
      <SettlingBanner port={fakePort({ thread: threadFixture({ activity: "idle" }), live })} />,
    );
    expect(screen.queryByTestId("composer.settling")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(2 * 60_000);
    });
    // A summary-only update shows it, with the same live state.
    await view.rerender(
      <SettlingBanner port={fakePort({ thread: threadFixture({ activity: "settling" }), live })} />,
    );
    expect(screen.getByText("Needs attention")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("composer.settling.toggle"));
    expect(screen.getByLabelText("Mark done")).toBeTruthy();
  });

  const expanded = async (jobs: object[], visible = true) => {
    const live = settlingWith(jobs);
    const banner = (shown: boolean) => (
      <ElapsedVisible value={shown}>
        <SettlingBanner
          port={fakePort({ thread: threadFixture({ activity: "settling" }), live })}
        />
      </ElapsedVisible>
    );
    const view = await renderComposer(banner(visible));
    await fireEvent.press(screen.getByTestId("composer.settling.toggle"));
    return { rerender: (shown: boolean) => view.rerender(banner(shown)), unmount: view.unmount };
  };

  it("runs every expanded job's time on one timer", async () => {
    const start = Date.now();
    const one = await expanded([job("a", start - 5_000)]);
    expect(elapsedClock.size).toBe(1);
    await one.unmount();
    expect(elapsedClock.size).toBe(0);
    expect(elapsedClock.armed).toBe(false);

    await expanded([
      job("a", start - 5_000),
      job("b", start - 65_000),
      job("c", start - 3_700_000),
    ]);
    expect(screen.getByText("command · 5s")).toBeTruthy();
    expect(screen.getByText("command · 1m 5s")).toBeTruthy();
    expect(screen.getByText("command · 1h 1m")).toBeTruthy();
    // Three rows wait on the clock's one timeout (ElapsedText sets none of its own).
    expect(elapsedClock.size).toBe(3);
    expect(elapsedClock.armed).toBe(true);
    const timeouts = jest.spyOn(globalThis, "setTimeout");
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(screen.getByText("command · 6s")).toBeTruthy();
    expect(screen.getByText("command · 1m 6s")).toBeTruthy();
    // The hour-long row waits for its next minute; the others for their next second.
    expect(screen.getByText("command · 1h 1m")).toBeTruthy();
    // The tick re-armed the one timeout once, for the earliest next change.
    expect(timeouts.mock.calls.filter(([, delay]) => delay === 1_000)).toHaveLength(1);
    timeouts.mockRestore();
  });

  it("schedules nothing while the composer is covered or the app is in the background", async () => {
    const start = Date.now();
    const view = await expanded([job("a", start - 5_000), job("b", start - 65_000)]);
    expect(elapsedClock.armed).toBe(true);
    // Covered by another screen.
    await view.rerender(false);
    expect(elapsedClock.size).toBe(0);
    expect(elapsedClock.armed).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(3_000);
    });
    expect(screen.getByText("command · 5s")).toBeTruthy();
    // In front again: it shows the current time and resumes.
    await view.rerender(true);
    expect(screen.getByText("command · 8s")).toBeTruthy();
    expect(elapsedClock.armed).toBe(true);

    // The app goes to the background: the timer stops; back in front, the times catch up.
    const change = (AppState.addEventListener as jest.Mock).mock.calls.at(-1)![1] as (
      state: string,
    ) => void;
    await act(async () => change("background"));
    expect(elapsedClock.armed).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(screen.getByText("command · 8s")).toBeTruthy();
    await act(async () => change("active"));
    expect(screen.getByText("command · 18s")).toBeTruthy();
    expect(elapsedClock.armed).toBe(true);
  });
});

describe("input dock kinds", () => {
  const input = (requestId: string, prompt: object): TimelineItem =>
    ({
      id: requestId,
      binding_id: "b1",
      created_ms: 1,
      on_path: true,
      body: { kind: "input", request_id: requestId, title: "Question", state: "live", prompt },
    }) as unknown as TimelineItem;

  it("answers confirm with Yes", async () => {
    const port = fakePort({ items: [input("c1", { kind: "confirm", message: "Proceed?" })] });
    await renderComposer(<ComposerSurface port={port} />);
    await fireEvent.press(screen.getByTestId("composer.dock.yes"));
    expect(port.mutations).toEqual([
      {
        command: "inputs.answer",
        thread_id: "t1",
        request_id: "c1",
        answer: { kind: "confirmed", confirmed: true },
      },
    ]);
  });

  it.each([true, false])(
    "answers CI read consent only with the chosen decision (%s)",
    async (confirmed) => {
      const requestId = `read-consent-${confirmed}`;
      const handle = {
        origin: "forge",
        account: "account",
        repository: { provider: "gitlab", project_id: "172" },
        kind: "job",
        resource: { type: "gitlab", id: "42", number: null },
        web_url: "https://forge.test/group/repo/-/jobs/42",
      };
      const port = fakePort({
        items: [
          input(requestId, {
            kind: "forge_read_consent",
            class: { type: "log" },
            selection: {
              job: handle,
              run: {
                ...handle,
                kind: "pipeline",
                resource: { type: "gitlab", id: "7", number: null },
              },
              sha: "a".repeat(40),
              attempt: null,
            },
          }),
        ],
      });
      await renderComposer(<ComposerSurface port={port} />);
      expect(screen.getByText(handle.web_url)).toBeOnTheScreen();
      expect(screen.getByText(/commit a{40}/)).toBeOnTheScreen();
      expect(port.mutations).toEqual([]);
      await fireEvent.press(screen.getByLabelText(confirmed ? "Permit read for 5 min" : "Deny"));
      expect(port.mutations).toEqual([
        {
          command: "inputs.answer",
          thread_id: "t1",
          request_id: requestId,
          answer: { kind: "confirmed", confirmed },
        },
      ]);
    },
  );

  it("answers select with the tapped option", async () => {
    const port = fakePort({
      items: [
        input("s1", {
          kind: "select",
          options: [{ label: "Keep" }, { label: "Drop (Recommended)" }],
        }),
      ],
    });
    await renderComposer(<ComposerSurface port={port} />);
    expect(screen.getByText("  Recommended")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("composer.dock.option.0"));
    expect(port.mutations[0]).toMatchObject({ answer: { kind: "value", value: "Keep" } });
  });

  it("answers ask questions once every single-choice question is answered", async () => {
    const port = fakePort({
      items: [
        input("a1", {
          kind: "ask",
          questions: [{ id: "q", question: "Which?", options: [{ label: "A" }, { label: "B" }] }],
        }),
      ],
    });
    await renderComposer(<ComposerSurface port={port} />);
    expect(screen.getByTestId("composer.dock.ask.submit").props.accessibilityState.disabled).toBe(
      true,
    );
    await fireEvent.press(screen.getByLabelText("B"));
    await fireEvent.press(screen.getByTestId("composer.dock.ask.submit"));
    expect(port.mutations[0]).toMatchObject({
      command: "inputs.answer",
      request_id: "a1",
      answer: { kind: "ask" },
    });
  });

  const NATIVE_FORM = {
    kind: "ask",
    questions: [
      {
        id: "name",
        question: "Release name?",
        options: [],
        form: {
          context: "Shown in the changelog.",
          custom: false,
          initial: [],
          required: true,
          inactivity_timeout_ms: 60_000,
          text: { multiline: false, placeholder: "v1.2.3", value: "" },
        },
      },
    ],
  };

  // Negative control: the same form on a machine without `inputs.activity@1` sends no report.
  it.each([
    ["granted", ["inputs.activity@1"]],
    ["not granted", []],
  ])("reports native-form edits with inputs.activity only when %s", async (_, features) => {
    const requestId = `form-${features.length}`;
    const port = fakePort({ features, items: [input(requestId, NATIVE_FORM)] });
    port.callResults["inputs.activity"] = { command: "inputs.activity" };
    await renderComposer(<ComposerSurface port={port} />);
    expect(screen.getByText("Shown in the changelog.")).toBeTruthy();
    expect(screen.getByText("Your answer (required)")).toBeTruthy();
    expect(screen.queryByLabelText("Your own answer to question 1")).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Your answer to question 1"), "v2");
    const reports = port.calls.filter((call) => call.command.command === "inputs.activity");
    expect(reports.map((call) => call.command)).toEqual(
      features.length
        ? [
            {
              command: "inputs.activity",
              thread_id: "t1",
              request_id: requestId,
              answers: [{ id: "name", selected_options: [], custom_input: "v2" }],
            },
          ]
        : [],
    );
    await fireEvent.press(screen.getByTestId("composer.dock.ask.submit"));
    expect(port.mutations).toEqual([
      {
        command: "inputs.answer",
        thread_id: "t1",
        request_id: requestId,
        answer: {
          kind: "ask",
          answers: [{ id: "name", selected_options: [], custom_input: "v2" }],
        },
      },
    ]);
  });

  /*
   * One report in flight, a newer edit queued, then the dock's owner goes
   * away before the reply. Negative control (`none`): with no disruption the
   * queued edit is sent, so the other cases would see a stale send if the
   * lane were not closed.
   */
  it.each(["none", "unmount", "reconnect", "binding replacement"] as const)(
    "drains queued form activity only while its owner lasts: %s",
    async (disruption) => {
      const requestId = `stale-${disruption}`;
      const sent: (string | null | undefined)[] = [];
      const replies: (() => void)[] = [];
      const base = fakePort({
        features: ["inputs.activity@1"],
        items: [input(requestId, NATIVE_FORM)],
      });
      const port = {
        ...base,
        call: (machineId: string, command: UiCommand) => {
          if (command.command !== "inputs.activity") return base.call(machineId, command);
          sent.push(command.answers[0]?.custom_input);
          const reply = Promise.withResolvers<UiCommandResult>();
          replies.push(() => reply.resolve({ command: "inputs.activity" } as UiCommandResult));
          return reply.promise;
        },
      };
      const view = await renderComposer(<ComposerSurface port={port} />);
      const field = () => screen.getByLabelText("Your answer to question 1");
      await fireEvent.changeText(field(), "a");
      await fireEvent.changeText(field(), "ab");
      expect(sent).toEqual(["a"]);

      await act(async () => {
        if (disruption === "unmount") view.unmount();
        if (disruption === "reconnect") {
          // Offline and back before React commits the offline port: only the generation shows it.
          view.rerender(<ComposerSurface port={{ ...port, online: false }} />);
          view.rerender(<ComposerSurface port={{ ...port, connectionGeneration: 2 }} />);
        }
        if (disruption === "binding replacement") {
          view.rerender(
            <ComposerSurface port={{ ...port, thread: threadFixture({ binding_id: "b2" }) }} />,
          );
        }
      });
      await act(async () => {
        replies.shift()!();
        await new Promise((resolve) => setImmediate(resolve));
      });
      expect(sent).toEqual(disruption === "none" ? ["a", "ab"] : ["a"]);

      // A new owner's own edits are still reported.
      if (disruption === "reconnect" || disruption === "binding replacement") {
        await fireEvent.changeText(field(), "abc");
        expect(sent).toEqual(["a", "abc"]);
      }
    },
  );

  it("never answers when offline", async () => {
    const port = fakePort({
      online: false,
      items: [input("o1", { kind: "confirm", message: "Proceed?" })],
    });
    await renderComposer(<ComposerSurface port={port} />);
    await fireEvent.press(screen.getByTestId("composer.dock.yes"));
    expect(port.mutations).toEqual([]);
    expect(screen.getByText("Reconnect workstation to answer.")).toBeTruthy();
  });
});

describe("child composer", () => {
  const child: ChildTarget = {
    agentId: "c1",
    name: "Reviewer",
    model: null,
    effort: null,
    running: true,
    parked: false,
    blocked: null,
    unavailable: { steer: null, follow_up: null, turn: null },
    definition: null,
  };

  it("steers a running child and starts a turn for a parked one", async () => {
    const port = fakePort({ childId: "c1" });
    expect(await sendToChild(port, child, "steer", "look again")).toEqual({ ok: true });
    expect(
      await sendToChild(port, { ...child, parked: true, definition: "reviewer" }, "turn", "start"),
    ).toEqual({ ok: true });
    expect(port.mutations).toEqual([
      { command: "agents.steer", thread_id: "t1", agent_id: "c1", text: "look again" },
      { command: "agents.turn", thread_id: "t1", agent_id: "c1", text: "start", agent: "reviewer" },
    ]);
  });

  it("refuses a blocked child or an empty message without sending", async () => {
    const port = fakePort({ childId: "c1" });
    expect(
      await sendToChild(port, { ...child, blocked: "Stopped for good." }, "steer", "x"),
    ).toEqual({ ok: false, message: "Stopped for good." });
    expect(await sendToChild(port, child, "steer", "  ")).toEqual({
      ok: false,
      message: "Enter a message for this child.",
    });
    expect(port.mutations).toEqual([]);
  });
});
