import {
  AccountId,
  accountInstanceId,
  ProviderInstanceId,
  type AccountRecord,
  type ServerProvider,
} from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_SERVER_SETTINGS } from "@noli/contracts/settings";

import {
  parseAccountOrder,
  parseAccountWeight,
  providerAccountRows,
  textGenerationAfterAccountOff,
} from "./provider-accounts";

const account = (id: string, kind: AccountRecord["kind"], order: number): AccountRecord =>
  ({
    id: AccountId.make(id),
    kind,
    label: id,
    identity: {},
    state: "ready",
    scope: "fleet",
    enabled: true,
    order,
    weight: 1,
    credentialGeneration: 0,
  }) as AccountRecord;

const provider = (instanceId: string, driver: string) =>
  ({ instanceId: ProviderInstanceId.make(instanceId), driver }) as unknown as ServerProvider;

describe("providerAccountRows", () => {
  it("lists each harness's accounts in order, and only the providers that are not harnesses", () => {
    const work = account("00000000-0000-4000-8000-00000000000a", "claude", 1);
    const personal = account("00000000-0000-4000-8000-00000000000b", "claude", 0);
    const codexKey = account("00000000-0000-4000-8000-00000000000c", "codex-api-key", 0);
    const workInstance = provider(`account-${work.id}`, "claudeAgent");
    const { rows, others } = providerAccountRows(
      [
        // The server's "Any Claude account" entry, and a harness instance outside the accounts.
        provider("claudeAgent", "claudeAgent"),
        provider("codex", "codex"),
        workInstance,
        provider("cursor", "cursor"),
      ],
      [work, codexKey, personal],
    );
    expect(rows.map((row) => row.account.id)).toEqual([personal.id, work.id, codexKey.id]);
    expect(rows[1]?.provider).toBe(workInstance);
    expect(rows[0]?.provider).toBeUndefined();
    expect(others.map((entry) => entry.instanceId)).toEqual([ProviderInstanceId.make("cursor")]);
  });
});

describe("typed account order and weight", () => {
  it("takes a whole place from 0, as the desktop's field does", () => {
    expect(parseAccountOrder(" 4 ")).toBe(4);
    expect(parseAccountOrder("0")).toBe(0);
    expect(parseAccountOrder("-1")).toBeNull();
    expect(parseAccountOrder("2.5")).toBeNull();
    expect(parseAccountOrder("")).toBeNull();
  });

  it("takes a whole weight from 1 to 100", () => {
    expect(parseAccountWeight("30")).toBe(30);
    expect(parseAccountWeight("100")).toBe(100);
    expect(parseAccountWeight("0")).toBeNull();
    expect(parseAccountWeight("101")).toBeNull();
    expect(parseAccountWeight("ten")).toBeNull();
  });
});

describe("text generation when an account is turned off", () => {
  const claude = account("00000000-0000-4000-8000-00000000000d", "claude", 0);
  const onIt = { instanceId: accountInstanceId(claude.id), model: "haiku" };
  const elsewhere = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };

  it("goes back to its default when it ran on that account", () => {
    expect(
      textGenerationAfterAccountOff({ account: claude, enabled: false, selection: onIt }),
    ).toEqual(DEFAULT_SERVER_SETTINGS.textGenerationModelSelection);
  });

  it("stays when it runs elsewhere, the account stays on, or was already off", () => {
    expect(
      textGenerationAfterAccountOff({ account: claude, enabled: false, selection: elsewhere }),
    ).toBeUndefined();
    expect(
      textGenerationAfterAccountOff({ account: claude, enabled: true, selection: onIt }),
    ).toBeUndefined();
    expect(
      textGenerationAfterAccountOff({
        account: { ...claude, enabled: false },
        enabled: false,
        selection: onIt,
      }),
    ).toBeUndefined();
  });
});
