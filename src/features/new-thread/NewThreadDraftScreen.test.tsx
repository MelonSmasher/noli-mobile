import type { UiCommandResult } from "@melonsmasher/noli-contracts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react-native";

import { threadSummary } from "../../storage/testing/fixtures";
import { renderFlow, settle, startData, type Answer, type RealData } from "./testing/real-data";

// The real AppData over SQLite and the facade double: the draft move, the
// held send and its recovery are the data layer's, not stand-ins.

const CREATED: UiCommandResult = {
  command: "threads.create",
  result: threadSummary("t-new", 1, { project_id: null }),
};
const SENT: UiCommandResult = { command: "turns.send", result: { turn_id: "turn-1" } };
const REFUSED: Answer = {
  error: { class: "invalid", code: "turn.rejected", message: "The agent isn't ready." },
};

let h: RealData;
afterEach(async () => {
  await h.stop();
  h.storage.dispose();
});

async function draftScreen(params: { machine: string; project?: string } = { machine: "mac" }) {
  return renderFlow(h.data, "NewThreadDraft", params);
}

async function type(text: string) {
  await act(async () => fireEvent.changeText(screen.getByTestId("draftComposer.input"), text));
  // The draft saves within 500 ms.
  await act(async () => h.clock.advance(600));
  await settle();
}

async function press(testID: string) {
  await act(async () => fireEvent.press(screen.getByTestId(testID)));
  await settle();
}

async function pressMatch(testID: RegExp) {
  await act(async () => fireEvent.press(screen.getByTestId(testID)));
  await settle();
}

/** Command ids of dispatched `turns.send` calls, in order. */
function sendDispatches(): string[] {
  return h.double.calls
    .filter((call) => call.kind === "dispatch")
    .map((call) => (call.payload as [{ command_id: string; command: string }, unknown])[0])
    .filter((operation) => operation.command === "turns.send")
    .map((operation) => operation.command_id);
}

describe("the first send through the real data layer", () => {
  it("follows the draft to the created thread and offers a refused message back", async () => {
    h = await startData();
    h.dispatches.push({ result: CREATED }, REFUSED);
    await draftScreen();
    await type("Ship it");
    await press("draftComposer.send");

    // The message moved with the draft and came back as a recovered send.
    expect(screen.getByText("Ship it")).toBeOnTheScreen();
    expect(screen.getByTestId("draftComposer.input").props.value).toBe("");
    expect(screen.getByTestId("newThread.draft.problem")).toBeOnTheScreen();

    await pressMatch(/^composer\.recovery\.restore\./);
    expect(screen.getByTestId("draftComposer.input").props.value).toBe("Ship it");
    h.dispatches.push({ result: SENT });
    await press("draftComposer.send");

    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-new");
    // The thread was created once; the second send went to it.
    expect(h.admitted()).toEqual(["threads.create", "turns.send", "turns.send"]);
  });

  it("never sends again while the first send's outcome is unknown, and retries it under its own id", async () => {
    h = await startData();
    h.dispatches.push({ result: CREATED }, { lost: true });
    await draftScreen();
    await type("Ship it");
    await press("draftComposer.send");
    expect(screen.getByTestId("newThread.draft.check")).toBeOnTheScreen();

    // Typing again and pressing Send dispatches nothing new.
    await type("Ship it again");
    await press("draftComposer.send");
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);

    // The receipt says it never arrived: it comes back with Retry.
    h.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    await press("newThread.draft.check");
    h.dispatches.push({ result: SENT });
    await pressMatch(/^composer\.recovery\.retry\./);

    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-new");
    const [first, retried] = sendDispatches();
    expect(retried).toBe(first);
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);
  });

  it("offers no Retry for a send whose outcome a server reset made uncertain", async () => {
    h = await startData();
    h.dispatches.push({ result: CREATED }, { lost: true });
    await draftScreen();
    await type("Ship it");
    await press("draftComposer.send");

    // The server was reset: nobody can say whether the message ran.
    h.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "server_changed" } });
    await press("newThread.draft.check");

    expect(screen.getByText("Ship it")).toBeOnTheScreen();
    expect(screen.getByTestId(/^composer\.recovery\.restore\./)).toBeOnTheScreen();
    expect(screen.queryByTestId(/^composer\.recovery\.retry\./)).toBeNull();
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);
  });

  it("finds a lost create again after the sheet closes and sends to its thread instead of creating another", async () => {
    h = await startData();
    h.dispatches.push({ lost: true });
    await draftScreen();
    await type("Ship it");
    await press("draftComposer.send");
    expect(screen.getByTestId("newThread.draft.held")).toBeOnTheScreen();
    // The sheet closes: the screen and its in-memory state are gone.
    await cleanup();

    // The receipt says the create ran.
    h.double.statusResult = async () => JSON.stringify({ state: "succeeded", result: CREATED });
    await draftScreen();
    expect(screen.getByTestId("draftComposer.input").props.value).toBe("Ship it");
    h.dispatches.push({ result: SENT });
    await press("draftComposer.send");

    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-new");
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);
  });

  it("holds a lost create across a restart until its receipt is known", async () => {
    h = await startData();
    h.dispatches.push({ lost: true });
    await draftScreen();
    await type("Ship it");
    await press("draftComposer.send");
    await cleanup();
    await h.stop();

    // A new process: the server has no answer yet.
    const storage = h.storage;
    h = await startData(storage);
    h.double.statusResult = async () => JSON.stringify({ state: "running" });
    await draftScreen();
    expect(screen.getByTestId("newThread.draft.held")).toBeOnTheScreen();
    expect(screen.getByTestId("draftComposer.send").props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press("draftComposer.send");
    expect(h.admitted()).toEqual([]);

    // Once the receipt says it never arrived, the user may create.
    h.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    await press("newThread.draft.heldAction");
    expect(screen.getByText(/never reached Studio/)).toBeOnTheScreen();
    await press("newThread.draft.heldAction");
    h.dispatches.push({ result: CREATED }, { result: SENT });
    await press("draftComposer.send");
    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-new");
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);
  });

  it("never turns a selected project that isn't available into a projectless thread", async () => {
    h = await startData();
    await draftScreen({ machine: "mac", project: "p-gone" });
    await type("Ship it");
    await press("draftComposer.send");
    expect(screen.getByTestId("newThread.draft.projectMissing")).toBeOnTheScreen();
    expect(h.admitted()).toEqual([]);
  });
});

describe("the new thread's session controls", () => {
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
    roles: [
      { name: "default", model: "anthropic/opus" },
      { name: "smol", model: "anthropic/sonnet" },
    ],
    favorites: [],
    refreshing: false,
    fetched_ms: 1,
    default_effort: "high",
    auto_model_enabled: false,
    prewalk: { enabled: false, target: "@smol" },
  };

  /** The machine: its settings name the `work` profile, whose catalog the server reports. */
  async function machineWithCatalog() {
    h = await startData();
    h.reads.set("settings.get", () => ({
      result: {
        command: "settings.get",
        result: { omp: { default_profile: "work" }, default_workspace: "worktree" },
      } as unknown as UiCommandResult,
    }));
    h.reads.set("omp.control", () => ({
      result: {
        command: "omp.control",
        result: {
          kind: "settings",
          data: {
            profile: "work",
            settings: [{ key: "tools.approvalMode", value: "yolo", sensitive: false }],
          },
        },
      } as unknown as UiCommandResult,
    }));
    await draftScreen();
    await act(async () => {
      h.double.send(h.double.latest("server"), "server" as never, [
        { server_id: "srv-1", model_catalogs: { work: CATALOG }, agents: [] } as never,
      ]);
      await settle();
    });
  }

  const pill = (kind: string) =>
    screen.getByTestId(`composer.session.${kind}`).props.accessibilityLabel as string;

  /** The settings `threads.create` was admitted with. */
  const createdWith = () =>
    (
      h.double.calls.find(
        (call) =>
          call.kind === "admit" &&
          (call.payload as { command: { command: string } }).command.command === "threads.create",
      )?.payload as { command: { settings: unknown } } | undefined
    )?.command.settings;

  it("selects the machine's approval mode before creation and keeps inheritance on first send", async () => {
    await machineWithCatalog();
    await press("composer.session.approval");
    expect(
      screen.getByTestId("composer.session.approval.never").props.accessibilityState.selected,
    ).toBe(true);
    await press("composer.session.approval.never");
    await type("Ship it");
    h.dispatches.push({ result: CREATED }, { result: SENT });
    await press("draftComposer.send");
    expect(createdWith()).toMatchObject({ approval: "agent_default", profile: "work" });
  });

  it("defaults from the machine and creates the thread with the model, effort, context and Prewalk picked", async () => {
    await machineWithCatalog();
    // The machine's profile and its catalog: the Main role and the default effort.
    expect(pill("model")).toBe("Model: Main");
    expect(pill("effort")).toBe("Effort level: High");
    expect(pill("prewalk")).toBe("Prewalk settings: Off");

    await press("composer.session.model");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Search models"), "sonnet"));
    await press("composer.session.model.anthropic/sonnet");
    expect(pill("model")).toBe("Model: Sonnet");
    // Sonnet has no High: the effort falls back to Auto, then Medium is picked.
    expect(pill("effort")).toBe("Effort level: Auto");
    await press("composer.session.effort");
    await press("composer.session.effort.medium");
    await press("composer.session.approval");
    await press("composer.session.approval.writes_only");
    await press("composer.session.context");
    await act(async () =>
      fireEvent(screen.getByLabelText("Extended context"), "valueChange", true),
    );
    await press("composer.session.prewalk");
    await act(async () => fireEvent(screen.getByLabelText("Prewalk"), "valueChange", true));
    expect(pill("prewalk")).toBe("Prewalk settings: On");
    // Nothing reaches the machine before the first Send.
    expect(h.admitted()).toEqual([]);

    await type("Ship it");
    const created = { ...CREATED.result, settings: { approval: "writes_only" } } as never;
    h.dispatches.push({ result: { command: "threads.create", result: created } }, { result: SENT });
    await press("draftComposer.send");

    expect(createdWith()).toEqual({
      approval: "writes_only",
      model: "anthropic/sonnet",
      thinking: "medium",
      profile: "work",
      auto_compaction: null,
      extended_context: true,
      prewalk: { enabled: true, target: null },
    });
    expect(h.admitted()).toEqual(["threads.create", "turns.send"]);
    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-new");
  });

  it("follows the machine's defaults until a pick, then keeps the pick", async () => {
    await machineWithCatalog();
    await press("composer.session.effort");
    await press("composer.session.effort.xhigh");
    // The catalog refreshes with another default effort: the pick stays.
    await act(async () => {
      h.double.send(h.double.latest("server"), "server" as never, [
        {
          server_id: "srv-1",
          model_catalogs: { work: { ...CATALOG, default_effort: "low" } },
          agents: [],
        } as never,
      ]);
      await settle();
    });
    expect(pill("effort")).toBe("Effort level: Xhigh");
    expect(pill("model")).toBe("Model: Main");

    await type("Ship it");
    h.dispatches.push({ result: CREATED }, { result: SENT });
    await press("draftComposer.send");
    expect(createdWith()).toMatchObject({ model: "@default", thinking: "xhigh", profile: "work" });
  });

  it("locks the controls once the thread exists", async () => {
    await machineWithCatalog();
    await type("Ship it");
    h.dispatches.push({ result: CREATED }, REFUSED);
    await press("draftComposer.send");
    // The send was refused: the screen stays on the created thread's draft.
    expect(screen.getByTestId("newThread.draft.problem")).toBeOnTheScreen();
    for (const kind of ["model", "effort", "approval", "context", "prewalk"]) {
      expect(screen.getByTestId(`composer.session.${kind}`).props.accessibilityState).toMatchObject(
        { disabled: true },
      );
    }
  });
});
