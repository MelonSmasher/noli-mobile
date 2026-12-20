import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { accountChoiceFor, pickerProviders, selectionOnInstance } from "./any-account-picker";

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const anyClaude = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("account-00000000-0000-4000-8000-00000000000a");
const personal = ProviderInstanceId.make("account-00000000-0000-4000-8000-00000000000b");

const provider = (
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  displayName: string,
  fields: Partial<ServerProvider> = {},
) =>
  ({
    instanceId,
    driver,
    displayName,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [
      { slug: "opus", name: "Opus", isDefault: true },
      { slug: "sonnet", name: "Sonnet" },
    ],
    ...fields,
  }) as unknown as ServerProvider;

const providers = [
  provider(anyClaude, claude, "Any Claude account"),
  provider(work, claude, "Work"),
  provider(personal, claude, "Personal"),
  provider(ProviderInstanceId.make("codex"), codex, "Codex"),
];

describe("pickerProviders", () => {
  it("offers a routed harness once, by its plain name, and hides its accounts", () => {
    const offered = pickerProviders(providers, [anyClaude]);
    expect(offered.map((entry) => [entry.instanceId, entry.displayName])).toEqual([
      [anyClaude, "Claude"],
      [ProviderInstanceId.make("codex"), "Codex"],
    ]);
  });

  it("puts a picked account in its harness's place", () => {
    expect(pickerProviders(providers, [work]).map((entry) => entry.instanceId)).toEqual([
      work,
      ProviderInstanceId.make("codex"),
    ]);
  });

  it("keeps a harness's accounts where the server routes none", () => {
    const unrouted = providers.filter((entry) => entry.instanceId !== anyClaude);
    expect(pickerProviders(unrouted, []).map((entry) => entry.instanceId)).toEqual([
      work,
      personal,
      ProviderInstanceId.make("codex"),
    ]);
  });
});

describe("the Account choice", () => {
  it("offers Automatic and each account that is on, with the ones not signed in disabled", () => {
    const signedOut = provider(personal, claude, "Personal", {
      auth: { status: "unauthenticated" },
    } as Partial<ServerProvider>);
    const choice = accountChoiceFor([providers[0]!, providers[1]!, signedOut], {
      instanceId: work,
      model: "opus",
    });
    expect(choice).toEqual({
      automatic: anyClaude,
      accounts: [
        { instanceId: work, label: "Work", disabled: false },
        { instanceId: personal, label: "Personal", disabled: true },
      ],
      current: work,
    });
  });

  it("is absent with fewer than two accounts on, or on a harness without accounts", () => {
    const one = [
      providers[0]!,
      providers[1]!,
      provider(personal, claude, "Personal", { enabled: false }),
    ];
    expect(accountChoiceFor(one, { instanceId: anyClaude, model: "opus" })).toBeNull();
    expect(
      accountChoiceFor(providers, { instanceId: ProviderInstanceId.make("codex"), model: "gpt" }),
    ).toBeNull();
  });

  it("keeps the model on the picked account, else takes its default", () => {
    expect(
      selectionOnInstance(providers, { instanceId: anyClaude, model: "sonnet" }, work),
    ).toEqual({ instanceId: work, model: "sonnet" });
    expect(selectionOnInstance(providers, { instanceId: anyClaude, model: "haiku" }, work)).toEqual(
      { instanceId: work, model: "opus" },
    );
  });
});
