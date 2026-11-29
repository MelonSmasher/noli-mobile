import type { ModelCatalog, ThreadSettings, UiCommandResult } from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

import { fakePort, liveFixture, threadFixture } from "../testing/fake-port";
import { renderComposer } from "../testing/render";
import { SessionActions } from "./SessionActions";
import { SessionControls } from "./SessionControls";
import {
  applySessionChange,
  AUTO_MODEL,
  chatSettingsForModel,
  effectiveExtendedContext,
  EXTENDED_CONTEXT_DESCRIPTION,
  sessionCommand,
  sessionDisabled,
  contextPricing,
} from "./settings";

jest.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));

const model = (id: string, levels: string[], extra: object = {}) => ({
  id,
  name: id.split("/")[1]!,
  provider: id.split("/")[0]!,
  reasoning: levels.length > 0,
  thinking_levels: levels,
  context_window: 200_000,
  ...extra,
});

const catalog = {
  models: [model("anthropic/opus", ["low", "high", "xhigh"]), model("openai/mini", [])],
  roles: [{ name: "default", model: "anthropic/opus" }],
  favorites: [],
  fetched_ms: 1,
  default_effort: "auto",
  auto_model_enabled: true,
} as unknown as ModelCatalog;

const settings: ThreadSettings = {
  approval: "always_ask",
  model: "anthropic/opus",
  thinking: "high",
  profile: "default",
};

describe("session settings", () => {
  it("keeps an effort the new model allows and falls back to Auto otherwise", () => {
    expect(chatSettingsForModel(settings, catalog, "anthropic/opus").thinking).toBe("high");
    expect(chatSettingsForModel(settings, catalog, "openai/mini").thinking).toBe("auto");
  });

  it("turns Prewalk off and effort to Auto for Auto Inference", () => {
    const next = applySessionChange(
      { ...settings, prewalk: { enabled: true } },
      { kind: "model", model: AUTO_MODEL },
      catalog,
    );
    expect(next).toMatchObject({
      model: AUTO_MODEL,
      thinking: "auto",
      prewalk: { enabled: false },
    });
  });

  it("builds the session.* commands", () => {
    expect(sessionCommand("t1", { kind: "approval", approval: "never" })).toEqual({
      command: "session.set_approval",
      thread_id: "t1",
      approval: "never",
    });
    expect(sessionCommand("t1", { kind: "extended_context", enabled: true })).toEqual({
      command: "session.set_extended_context",
      thread_id: "t1",
      enabled: true,
    });
    expect(sessionCommand("t1", { kind: "model", model: "@default" })).toEqual({
      command: "session.set_model",
      thread_id: "t1",
      model: "@default",
    });
  });

  it("takes extended context from the thread, else the policy, else off; pricing only when published", () => {
    expect(effectiveExtendedContext(null, null)).toBe(false);
    expect(effectiveExtendedContext(null, { extended_context: true })).toBe(true);
    expect(
      effectiveExtendedContext(
        { ...settings, extended_context: false },
        { extended_context: true },
      ),
    ).toBe(false);
    expect(
      contextPricing(
        model("a/b", [], {
          context_pricing: { pricing: "tiered", above_tokens: 200_000 },
        }) as never,
      ).verified,
    ).toBe(true);
    expect(contextPricing(null).note).toBe("Context pricing unknown");
    expect(EXTENDED_CONTEXT_DESCRIPTION).toBe(
      "Uses each model's full context window. Premium long-context pricing may apply.",
    );
  });

  it("disables every picker offline and on archived threads", () => {
    const thread = threadFixture();
    const online = sessionDisabled({
      online: true,
      thread,
      live: liveFixture(),
      catalog,
      autoModelAvailable: false,
    });
    expect(Object.values(online).some(Boolean)).toBe(false);
    expect(
      Object.values(
        sessionDisabled({ online: false, thread, live: null, catalog, autoModelAvailable: false }),
      ).every(Boolean),
    ).toBe(true);
    expect(
      sessionDisabled({
        online: true,
        thread: threadFixture({ state: "archived" }),
        live: null,
        catalog,
        autoModelAvailable: false,
      }).model,
    ).toBe(true);
  });
});

describe("SessionControls", () => {
  const port = (overrides = {}) =>
    fakePort({
      thread: threadFixture({ settings }),
      serverInfo: { model_catalogs: { default: catalog }, agents: [] } as never,
      ...overrides,
    });

  const nativeResult = (profile: string, mode: object): UiCommandResult =>
    ({
      command: "omp.control",
      result: {
        kind: "settings",
        data: { profile, settings: [{ key: "tools.approvalMode", sensitive: false, ...mode }] },
      },
    }) as unknown as UiCommandResult;

  it("selects the machine's actual inherited mode without restarting active work for the same pick", async () => {
    const target = port({
      thread: threadFixture({
        settings: { ...settings, approval: "agent_default" },
        activity: "running",
      }),
    });
    target.callResults["omp.control"] = nativeResult("default", { value: "yolo" });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await renderComposer(<SessionControls port={target} />);
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    expect(
      screen.getByTestId("composer.session.approval.never").props.accessibilityState.selected,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("composer.session.approval.never"));
    expect(target.mutations).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });
  it("keeps legacy threads on the default profile and honors native, thread and live precedence", async () => {
    const target = port({
      thread: threadFixture({
        settings: { ...settings, profile: null, approval: "agent_default" },
      }),
    });
    target.callResults["settings.get"] = {
      command: "settings.get",
      result: { omp: { default_profile: "work" } },
    } as unknown as UiCommandResult;
    target.callResults["omp.control"] = nativeResult("default", { default: "write" });
    const view = await renderComposer(<SessionControls port={target} />);
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    expect(
      screen.getByTestId("composer.session.approval.writes_only").props.accessibilityState.selected,
    ).toBe(true);

    const explicit = port({
      thread: threadFixture({ settings: { ...settings, approval: "never" } }),
    });
    await view.rerender(<SessionControls port={explicit} />);
    expect(
      screen.getByTestId("composer.session.approval.never").props.accessibilityState.selected,
    ).toBe(true);
    const live = port({
      thread: explicit.thread,
      live: liveFixture({ session: { approvalMode: "always-ask" } } as never),
    });
    await view.rerender(<SessionControls port={live} />);
    expect(
      screen.getByTestId("composer.session.approval.always_ask").props.accessibilityState.selected,
    ).toBe(true);
  });

  it("ignores a late approval read after switching machines and profiles", async () => {
    const { promise: oldRead, resolve: finishOld } = Promise.withResolvers<UiCommandResult>();
    const first = port({
      thread: threadFixture({ settings: { ...settings, approval: "agent_default" } }),
      call: () => oldRead,
    });
    const view = await renderComposer(<SessionControls port={first} />);
    const second = port({
      machineId: "another-machine",
      thread: threadFixture({
        settings: { ...settings, profile: "work", approval: "agent_default" },
      }),
    });
    second.callResults["omp.control"] = nativeResult("work", { value: "write" });
    await view.rerender(<SessionControls port={second} />);
    await act(async () => finishOld(nativeResult("default", { value: "yolo" })));
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    expect(
      screen.getByTestId("composer.session.approval.writes_only").props.accessibilityState.selected,
    ).toBe(true);
    expect(
      screen.getByTestId("composer.session.approval.never").props.accessibilityState.selected,
    ).toBe(false);
  });

  it("does not select a guessed mode when the machine refuses the read", async () => {
    const target = port({
      thread: threadFixture({ settings: { ...settings, approval: "agent_default" } }),
    });
    target.callResults["omp.control"] = new Error("Approval settings unavailable.");
    await renderComposer(<SessionControls port={target} />);
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    for (const mode of ["always_ask", "writes_only", "never"]) {
      expect(
        screen.getByTestId(`composer.session.approval.${mode}`).props.accessibilityState.selected,
      ).toBe(false);
    }
    await fireEvent.press(screen.getByTestId("composer.session.approval.always_ask"));
    expect(target.mutations).toEqual([
      { command: "session.set_approval", thread_id: "t1", approval: "always_ask" },
    ]);
  });

  it("sends session.set_thinking for an effort pick", async () => {
    const target = port();
    await renderComposer(<SessionControls port={target} />);
    await fireEvent.press(screen.getByTestId("composer.session.effort"));
    await fireEvent.press(screen.getByTestId("composer.session.effort.low"));
    expect(target.mutations).toEqual([
      { command: "session.set_thinking", thread_id: "t1", level: "low" },
    ]);
  });

  it("sends session.set_model for a model pick and shows the server's refusal", async () => {
    const target = port();
    target.mutateOutcomes.push({
      state: "failed",
      error: { class: "capability", code: "x", message: "Model switch unavailable." },
    });
    await renderComposer(<SessionControls port={target} />);
    await fireEvent.press(screen.getByTestId("composer.session.model"));
    await fireEvent.changeText(screen.getByLabelText("Search models"), "mini");
    await fireEvent.press(screen.getByTestId("composer.session.model.openai/mini"));
    expect(target.mutations).toEqual([
      { command: "session.set_model", thread_id: "t1", model: "openai/mini" },
    ]);
    expect(screen.getByTestId("composer.session.error").props.children).toBe(
      "Model switch unavailable.",
    );
  });

  it("asks before changing approval while work is active, and only then", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const idle = port();
    const view = await renderComposer(<SessionControls port={idle} />);
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    await fireEvent.press(screen.getByTestId("composer.session.approval.never"));
    expect(alert).not.toHaveBeenCalled();
    expect(idle.mutations).toEqual([
      { command: "session.set_approval", thread_id: "t1", approval: "never" },
    ]);

    const busy = port({ thread: threadFixture({ settings, activity: "running" }) });
    await view.rerender(<SessionControls port={busy} />);
    await fireEvent.press(screen.getByTestId("composer.session.approval"));
    await fireEvent.press(screen.getByTestId("composer.session.approval.never"));
    expect(busy.mutations).toEqual([]);
    expect(alert.mock.calls[0]![1]).toMatch(/will interrupt active agent work/);
    const confirm = alert.mock.calls[0]![2]!.find(
      (button) => button.text === "Change approval mode",
    )!;
    await act(async () => confirm.onPress!());
    expect(busy.mutations).toEqual([
      { command: "session.set_approval", thread_id: "t1", approval: "never" },
    ]);
    alert.mockRestore();
  });

  it("disables the pills offline", async () => {
    await renderComposer(<SessionControls port={port({ online: false })} />);
    expect(screen.getByTestId("composer.session.model").props.accessibilityState.disabled).toBe(
      true,
    );
  });
});

describe("SessionActions", () => {
  it("confirms, then compacts; Handoff waits for the turn to end", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const target = fakePort({
      thread: threadFixture({ activity: "running" }),
      live: liveFixture({
        capabilities: ["compact", "handoff"],
        session: { activity: "running" },
      } as never),
    });
    await renderComposer(<SessionActions port={target} />);
    expect(screen.getByText("Available once the turn ends")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("session.compact"));
    expect(target.mutations).toEqual([]);
    await act(async () =>
      alert.mock.calls[0]![2]!.find((button) => button.text === "Compact")!.onPress!(),
    );
    expect(target.mutations).toEqual([{ command: "session.compact", thread_id: "t1" }]);
    alert.mockRestore();
  });
});
