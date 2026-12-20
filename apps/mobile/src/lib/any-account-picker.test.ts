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

  it("keeps the harness offered beside a picked account that can't run, so the thread can leave it", () => {
    const usable = (entry: ServerProvider) => entry.instanceId !== work;
    expect(pickerProviders(providers, [work], usable).map((entry) => entry.instanceId)).toEqual([
      anyClaude,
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
  const readyOnly = (list: ReadonlyArray<ServerProvider>) => (instanceId: ProviderInstanceId) => {
    const entry = list.find((candidate) => candidate.instanceId === instanceId);
    return entry !== undefined && entry.auth.status === "authenticated";
  };

  it("offers Automatic and each account that is on, with the ones the picker won't offer disabled", () => {
    const signedOut = provider(personal, claude, "Personal", {
      auth: { status: "unauthenticated" },
    } as Partial<ServerProvider>);
    const list = [providers[0]!, providers[1]!, signedOut];
    expect(accountChoiceFor(list, { instanceId: work, model: "opus" }, readyOnly(list))).toEqual({
      automatic: anyClaude,
      automaticDisabled: false,
      accounts: [
        { instanceId: work, label: "Work", disabled: false },
        { instanceId: personal, label: "Personal", disabled: true },
      ],
      current: work,
    });
  });

  it("is absent where nothing else can be picked, or on a harness without accounts", () => {
    const one = [
      providers[0]!,
      providers[1]!,
      provider(personal, claude, "Personal", { enabled: false }),
    ];
    const always = () => true;
    expect(accountChoiceFor(one, { instanceId: anyClaude, model: "opus" }, always)).toBeNull();
    // Pinned to the one account still on, the thread can go back to Automatic.
    expect(accountChoiceFor(one, { instanceId: work, model: "opus" }, always)).toMatchObject({
      automatic: anyClaude,
      current: work,
    });
    expect(
      accountChoiceFor(
        providers,
        { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
        always,
      ),
    ).toBeNull();
    // Under a lock that allows only the current entry, there is nothing to change to.
    expect(
      accountChoiceFor(
        providers,
        { instanceId: work, model: "opus" },
        (instanceId) => instanceId === work,
      ),
    ).toBeNull();
  });

  it("keeps the model on the picked account, else takes its default, leaving out hidden ones", () => {
    expect(
      selectionOnInstance(providers, { instanceId: anyClaude, model: "sonnet" }, work),
    ).toEqual({ instanceId: work, model: "sonnet" });
    expect(selectionOnInstance(providers, { instanceId: anyClaude, model: "haiku" }, work)).toEqual(
      { instanceId: work, model: "opus" },
    );
    expect(
      selectionOnInstance(
        providers,
        { instanceId: anyClaude, model: "haiku" },
        work,
        new Set(["opus"]),
      ),
    ).toEqual({ instanceId: work, model: "sonnet" });
    // A model the account hides isn't kept, even when it is the current one.
    expect(
      selectionOnInstance(
        providers,
        { instanceId: anyClaude, model: "opus" },
        work,
        new Set(["opus"]),
      ),
    ).toEqual({ instanceId: work, model: "sonnet" });
  });
});
