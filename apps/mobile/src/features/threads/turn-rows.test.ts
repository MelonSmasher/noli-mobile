import type { TimelineSourceRun } from "@noli/client-runtime/handoff";
import {
  MessageId,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2Rollover,
  type ServerProvider,
} from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  accountSwitchLine,
  autoModelLine,
  fallbackLine,
  fallbackTargetLabel,
  limitResetDescription,
  prewalkLine,
  rolloverDescription,
  runRowFacts,
  selectionModelName,
  standingRollover,
} from "./turn-rows";

const accountA = ProviderInstanceId.make("account-00000000-0000-4000-8000-00000000000a");
const accountB = ProviderInstanceId.make("account-00000000-0000-4000-8000-00000000000b");
const codex = ProviderInstanceId.make("codex");

const providers = [
  { instanceId: accountA, displayName: "Work", driver: "codex", models: [] },
  { instanceId: accountB, displayName: "Personal", driver: "codex", models: [] },
  {
    instanceId: codex,
    displayName: "Codex",
    driver: "codex",
    models: [{ slug: "gpt-big", name: "GPT Big" }],
  },
] as unknown as ReadonlyArray<ServerProvider>;

const run = (
  id: string,
  ordinal: number,
  instanceId: ProviderInstanceId,
  fields: Partial<TimelineSourceRun> = {},
): TimelineSourceRun => ({
  id: RunId.make(id),
  ordinal,
  status: "completed",
  userMessageId: MessageId.make(`${id}-prompt`),
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt" },
  contextHandoffId: null,
  ...fields,
});

describe("runRowFacts", () => {
  it("keeps only runs with something to show: another account, a plan that never ran", () => {
    const facts = runRowFacts([
      run("first", 1, accountA),
      run("moved", 2, accountB),
      run("stayed", 3, accountB, { prewalkEnded: "no_plan" }),
    ]);
    expect([...facts.keys()]).toEqual([RunId.make("moved"), RunId.make("stayed")]);
    expect(facts.get(RunId.make("moved"))).toEqual({
      userMessageId: MessageId.make("moved-prompt"),
      providerInstanceId: accountB,
      accountSwitched: true,
      prewalkEnded: undefined,
    });
    expect(facts.get(RunId.make("stayed"))?.accountSwitched).toBe(false);
  });
});

describe("the rows' words, as the desktop has them", () => {
  it("names a router's model without its sub-provider, as the desktop does", () => {
    const router = ProviderInstanceId.make("router");
    const routed = [
      {
        instanceId: router,
        displayName: "Router",
        driver: "opencode",
        models: [
          { slug: "anthropic/sonnet", name: "Anthropic: Sonnet Max", subProvider: "Anthropic" },
        ],
      },
    ] as unknown as ReadonlyArray<ServerProvider>;
    expect(selectionModelName({ instanceId: router, model: "anthropic/sonnet" }, routed)).toBe(
      "Sonnet Max",
    );
    expect(selectionModelName({ instanceId: router, model: "gone" }, routed)).toBe("gone");
  });

  it("names a fallback's target by what changed, and why it moved", () => {
    const to = { instanceId: codex, model: "gpt-big" };
    expect(fallbackTargetLabel({ to, step: "account" }, providers)).toBe("Codex");
    expect(fallbackTargetLabel({ to, step: "model" }, providers)).toBe("Big");
    expect(fallbackTargetLabel({ to, step: "driver" }, providers)).toBe("Codex Big");
    const line = fallbackLine(
      { ofRunId: RunId.make("failed"), reason: "usage_limit", step: "model", count: 1, to },
      providers,
    );
    expect(line).toEqual({
      icon: "arrow.left.arrow.right",
      label: "Moved to Big",
      detail: "Usage limit reached",
    });
    // A reason the desktop has no words for reads as a provider error.
    expect(
      fallbackLine(
        { ofRunId: RunId.make("failed"), reason: "transient", step: "model", count: 1, to },
        providers,
      ).detail,
    ).toBe("Provider error");
  });

  it("names the account a turn moved to, or its id when the machine does not know it", () => {
    expect(accountSwitchLine(accountB, providers).label).toBe("Now on Personal");
    const unknown = ProviderInstanceId.make("account-00000000-0000-4000-8000-0000000000ff");
    expect(accountSwitchLine(unknown, providers).label).toBe(`Now on ${unknown}`);
  });

  it("gives Auto's own reason, or why it used the default", () => {
    const selection = { instanceId: codex, model: "gpt-big" };
    expect(
      autoModelLine({ selection, outcome: "selected", reason: "Fast and cheap" }, providers),
    ).toEqual({ icon: "wand.and.stars", label: "Auto chose Big", detail: "Fast and cheap" });
    expect(
      autoModelLine(
        { selection, outcome: "default", fallbackReason: "no_benchmark_data" },
        providers,
      ),
    ).toEqual({
      icon: "wand.and.stars",
      label: "Auto used the default, Big",
      detail: "No benchmark data in this build",
    });
    expect(autoModelLine({ selection, outcome: "default" }, providers).detail).toBeNull();
  });

  it("says where Plan first implements next, why it never did, or both models", () => {
    const prewalk = {
      phase: "plan" as const,
      from: { instanceId: codex, model: "gpt-big" },
      into: { instanceId: codex, model: "gpt" },
    };
    expect(prewalkLine(prewalk, undefined, providers)).toEqual({
      icon: "checklist",
      label: "Plan first on Big",
      detail: "Then implementing on gpt",
    });
    expect(prewalkLine(prewalk, "cancelled", providers).detail).toBe(
      "Not implemented: the handoff was cancelled",
    );
    expect(prewalkLine({ ...prewalk, phase: "implement" }, undefined, providers)).toEqual({
      icon: "checklist",
      label: "Planned on Big, implementing on gpt",
      detail: null,
    });
  });
});

describe("a rollover at a usage limit", () => {
  const runId = RunId.make("stopped");
  const rollover: OrchestrationV2Rollover = {
    runId,
    status: "offered",
    to: { instanceId: accountB, model: "gpt" },
    step: "account",
  };
  const stopped = {
    runtime: { status: "failed", lastErrorClass: "usage_limit" },
    latestRun: { runId },
    rollover,
  } as unknown as Parameters<typeof standingRollover>[0];

  it("stands only for the run the usage limit stopped", () => {
    expect(standingRollover(stopped)).toBe(rollover);
    expect(
      standingRollover({ ...stopped, rollover: { ...rollover, runId: RunId.make("older") } }),
    ).toBeNull();
    expect(
      standingRollover({
        ...stopped,
        runtime: { status: "failed", lastErrorClass: "auth" },
      } as unknown as Parameters<typeof standingRollover>[0]),
    ).toBeNull();
  });

  it("reads as the desktop's banner in each state", () => {
    const reset = limitResetDescription({ time: "Dec 19, 5:00 PM", resumes: false, passed: false });
    expect(reset).toBe("Resets Dec 19, 5:00 PM");
    const describe_ = (status: OrchestrationV2Rollover["status"], availableAt: string | null) =>
      rolloverDescription({
        rollover: { ...rollover, status },
        target: "Personal",
        reset,
        availableAt,
      });
    expect(describe_("offered", null)).toBe("Resets Dec 19, 5:00 PM · Personal has usage left");
    expect(describe_("accepted", null)).toBe("Continuing on Personal…");
    expect(describe_("waiting", "Dec 19, 4:00 PM")).toBe(
      "Resets Dec 19, 5:00 PM · Personal has usage again Dec 19, 4:00 PM",
    );
    expect(describe_("waiting", null)).toBe(reset);
    expect(limitResetDescription({ time: null, resumes: false, passed: false })).toBe(
      "Reset time unavailable; retry manually",
    );
  });
});
