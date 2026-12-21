import {
  accountDriverKind,
  accountInstanceId,
  AccountSignInKind,
  type AccountRecord,
  type ProviderDriverKind,
  type ServerProvider,
  type ServerSettings,
} from "@noli/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@noli/contracts/settings";

/** Harnesses whose instances come only from accounts, as on the desktop's Providers page. */
export const ACCOUNT_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  [...AccountSignInKind.literals, "opencode-api-key" as const].flatMap(
    (kind) => accountDriverKind(kind) ?? [],
  ),
);

export interface AccountRowModel {
  readonly account: AccountRecord;
  /** The instance the account projects to, when this machine lists one. */
  readonly provider: ServerProvider | undefined;
}

/**
 * The Providers page of a server with accounts, as the desktop lays it out: each harness's
 * accounts, by harness then by order, and the providers that are not harnesses. A harness's
 * other instances, and the "Any … account" entry the server adds for the picker, are left out.
 */
export function providerAccountRows(
  providers: ReadonlyArray<ServerProvider>,
  accounts: ReadonlyArray<AccountRecord>,
): {
  readonly rows: ReadonlyArray<AccountRowModel>;
  readonly others: ReadonlyArray<ServerProvider>;
} {
  const byOrder = [...accounts].sort((a, b) => a.order - b.order);
  const rows = [...ACCOUNT_DRIVERS].flatMap((driver) => {
    const own = byOrder.filter((account) => accountDriverKind(account.kind) === driver);
    return own.map((account) => ({
      account,
      provider: providers.find(
        (candidate) => candidate.instanceId === accountInstanceId(account.id),
      ),
    }));
  });
  return { rows, others: providers.filter((provider) => !ACCOUNT_DRIVERS.has(provider.driver)) };
}

/** A typed place in the order: a whole number from 0, as the desktop's Order field takes. */
export function parseAccountOrder(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,9}$/.test(value)) return null;
  return Number(value);
}

/** A typed weight: a whole number from 1 to 100, as the desktop's Weight field takes. */
export function parseAccountWeight(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,3}$/.test(value)) return null;
  const weight = Number(value);
  return weight >= 1 && weight <= 100 ? weight : null;
}

/**
 * As the desktop's `textGenerationSelectionAfterDisable`: turning off the account text generation
 * runs on resets text generation to its default. Turning it back on restores nothing.
 */
export function textGenerationAfterAccountOff(input: {
  readonly account: AccountRecord;
  readonly enabled: boolean;
  readonly selection: ServerSettings["textGenerationModelSelection"] | undefined;
}): ServerSettings["textGenerationModelSelection"] | undefined {
  return input.account.enabled &&
    !input.enabled &&
    input.selection?.instanceId === accountInstanceId(input.account.id)
    ? DEFAULT_SERVER_SETTINGS.textGenerationModelSelection
    : undefined;
}
