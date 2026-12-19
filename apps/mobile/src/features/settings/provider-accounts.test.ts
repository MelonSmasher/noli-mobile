import {
  AccountId,
  ProviderInstanceId,
  type AccountRecord,
  type ServerProvider,
} from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  accountOrderChoices,
  accountWeightChoices,
  providerAccountRows,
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
    expect(rows.map((row) => row.siblings)).toEqual([2, 2, 1]);
    expect(rows[1]?.provider).toBe(workInstance);
    expect(rows[0]?.provider).toBeUndefined();
    expect(others.map((entry) => entry.instanceId)).toEqual([ProviderInstanceId.make("cursor")]);
  });
});

describe("account order and weight choices", () => {
  it("offers a place per account and keeps one held outside that range", () => {
    expect(accountOrderChoices(3, 1)).toEqual([0, 1, 2]);
    expect(accountOrderChoices(2, 10)).toEqual([0, 1, 10]);
    expect(accountOrderChoices(0, 0)).toEqual([0]);
  });

  it("offers preset weights and keeps the current one", () => {
    expect(accountWeightChoices(10)).toEqual([1, 10, 25, 50, 100]);
    expect(accountWeightChoices(33)).toEqual([1, 10, 25, 33, 50, 100]);
  });
});
