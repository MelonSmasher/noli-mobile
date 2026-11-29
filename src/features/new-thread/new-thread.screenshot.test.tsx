import type { UiCommandResult } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { contrastFailures, DEVICE, setDevice, stable } from "../../__render__/render-checks";
import { threadSummary } from "../../storage/testing/fixtures";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../ui/theme";
import { renderFlow, settle, startData, type RealData } from "./testing/real-data";

jest.mock("react-native-keyboard-controller", () =>
  jest.requireActual("react-native-keyboard-controller/jest"),
);

// The new-thread screen over the real AppData and the facade double, with a
// machine that names its OMP profile and reports that profile's catalog.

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

let h: RealData;
afterEach(async () => {
  await h.stop();
  h.storage.dispose();
});

async function press(testID: string) {
  await act(async () => fireEvent.press(screen.getByTestId(testID)));
  await settle();
}

async function draftScreen(appearance: Appearance) {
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
  await renderFlow(h.data, "NewThreadDraft", { machine: "mac" }, appearance);
  await act(async () => {
    h.double.send(h.double.latest("server"), "server" as never, [
      { server_id: "srv-1", model_catalogs: { work: CATALOG }, agents: [] } as never,
    ]);
    await settle();
  });
}

async function type(text: string) {
  await act(async () => fireEvent.changeText(screen.getByTestId("draftComposer.input"), text));
  await act(async () => h.clock.advance(600));
  await settle();
}

const STATES: Record<string, () => Promise<void>> = {
  /** Nothing picked: the machine's profile, Main role and default effort. */
  MachineDefaults: async () => undefined,
  /** Sonnet at Medium with Prewalk on, a message typed. */
  Picked: async () => {
    await press("composer.session.model");
    await act(async () => fireEvent.changeText(screen.getByLabelText("Search models"), "sonnet"));
    await press("composer.session.model.anthropic/sonnet");
    await press("composer.session.effort");
    await press("composer.session.effort.medium");
    await press("composer.session.prewalk");
    await act(async () => fireEvent(screen.getByLabelText("Prewalk"), "valueChange", true));
    await act(async () => fireEvent.press(screen.getByLabelText("Close Prewalk")));
    await settle();
    await type("Port the composer to the new-thread screen");
  },
  /** The thread was created but the first send never arrived: Restore, Retry, Discard. */
  NeverArrived: async () => {
    await type("Ship it");
    h.dispatches.push(
      { result: { command: "threads.create", result: threadSummary("t-new", 1) } },
      { lost: true },
    );
    await press("draftComposer.send");
    h.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "not_received" } });
    await press("newThread.draft.check");
  },
};

const APPEARANCES: Appearance[] = ["light", "dark"];

beforeEach(() => setDevice());

describe.each(APPEARANCES)(`new thread on ${DEVICE.name}, Evergruv %s`, (appearance) => {
  it.each(Object.keys(STATES))("%s", async (name) => {
    await draftScreen(appearance);
    await STATES[name]!();
    const tree = screen.toJSON();
    const background = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
    expect(contrastFailures(tree, background)).toEqual([]);
    expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
  });
});
