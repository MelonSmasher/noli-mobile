import { ProviderDriverKind, ProviderInstanceId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  armPlanFirst,
  canPlanFirstOn,
  canSendPlanFirst,
  canSendPlanFirstOn,
  disarmPlanFirst,
  planFirstOffered,
  planFirstRuledOut,
  readPlanFirstArm,
} from "./plan-first-arms";

const claude = ProviderInstanceId.make("claude-work");
const gemini = ProviderInstanceId.make("antigravity");
const claudeAgent = ProviderDriverKind.make("claudeAgent");
const antigravity = ProviderDriverKind.make("antigravity");
const providers = [
  { instanceId: claude, driver: claudeAgent, enabled: true },
  { instanceId: gemini, driver: antigravity, enabled: true },
];

describe("Plan first arms", () => {
  it("a send clears only the arm it read, so one made meanwhile stays for the next message", () => {
    const key = "env:thread-arms";
    armPlanFirst(key, 1);
    const read = readPlanFirstArm(key);
    armPlanFirst(key, 2);
    disarmPlanFirst(key, read);
    expect(readPlanFirstArm(key)).toBe(2);
    disarmPlanFirst(key);
    expect(readPlanFirstArm(key)).toBeUndefined();
  });
});

describe("which models plan first", () => {
  it("plans only on Claude and Codex, by the instance's driver or an any-account pick", () => {
    expect(canPlanFirstOn(claude, providers)).toBe(true);
    expect(canPlanFirstOn(gemini, providers)).toBe(false);
    // "Any Codex account" is the driver's own id, which no listed provider has.
    expect(canPlanFirstOn(ProviderInstanceId.make("codex"), providers)).toBe(true);
    // Auto names no instance, so a thread on Auto never plans first.
    expect(canPlanFirstOn(ProviderInstanceId.make("auto"), providers)).toBe(false);
  });

  it("follows the machine's planning model when one is set, else the thread's", () => {
    expect(canSendPlanFirst(gemini, { instanceId: claude, model: "opus" }, providers)).toBe(true);
    expect(canSendPlanFirst(claude, { instanceId: gemini, model: "gem" }, providers)).toBe(false);
    expect(canSendPlanFirst(claude, undefined, providers)).toBe(true);
  });

  it("never sends Plan first before the machine's config loads, where the chip cannot show it", () => {
    const codexAnyAccount = ProviderInstanceId.make("codex");
    expect(canSendPlanFirstOn(codexAnyAccount, null)).toBe(false);
    expect(
      canSendPlanFirstOn(codexAnyAccount, {
        settings: { accountRouting: { prewalk: { auto: "off" } } },
        providers: [],
      } as never),
    ).toBe(true);
  });

  it("is offered, disabled, on a model that cannot plan while some enabled provider can", () => {
    expect(planFirstOffered(gemini, undefined, providers)).toBe(true);
    expect(
      planFirstOffered(gemini, undefined, [
        { instanceId: claude, driver: claudeAgent, enabled: false },
        { instanceId: gemini, driver: antigravity, enabled: true },
      ]),
    ).toBe(false);
  });
});

describe("an arm the machine rules out", () => {
  it("ends once the providers are known and the planner can't plan, and waits before that", () => {
    const config = (from: { instanceId: ProviderInstanceId; model: string } | undefined) =>
      ({
        settings: { accountRouting: { prewalk: { auto: "off", ...(from ? { from } : {}) } } },
        providers,
      }) as never;
    expect(planFirstRuledOut(claude, config({ instanceId: gemini, model: "gem" }))).toBe(true);
    expect(planFirstRuledOut(claude, config(undefined))).toBe(false);
    expect(planFirstRuledOut(gemini, config({ instanceId: claude, model: "opus" }))).toBe(false);
    expect(planFirstRuledOut(claude, null)).toBe(false);
    expect(
      planFirstRuledOut(claude, {
        settings: { accountRouting: { prewalk: { auto: "off", from: { instanceId: gemini } } } },
        providers: [],
      } as never),
    ).toBe(false);
  });
});
