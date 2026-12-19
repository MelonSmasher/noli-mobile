import {
  accountDriverKind,
  accountInstanceId,
  AccountSignInKind,
  type AccountRecord,
  type ProviderDriverKind,
  type ServerProvider,
} from "@noli/contracts";

/** Harnesses whose instances come only from accounts, as on the desktop's Providers page. */
export const ACCOUNT_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  [...AccountSignInKind.literals, "opencode-api-key" as const].flatMap(
    (kind) => accountDriverKind(kind) ?? [],
  ),
);

const WEIGHT_PRESETS = [1, 10, 25, 50, 100];

export interface AccountRowModel {
  readonly account: AccountRecord;
  /** The instance the account projects to, when this machine lists one. */
  readonly provider: ServerProvider | undefined;
  /** How many accounts its harness has, for the order choices. */
  readonly siblings: number;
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
      siblings: own.length,
    }));
  });
  return { rows, others: providers.filter((provider) => !ACCOUNT_DRIVERS.has(provider.driver)) };
}

/** Places an account may take: one per account of its harness, and the one it holds. */
export function accountOrderChoices(siblings: number, current: number): ReadonlyArray<number> {
  const choices = new Set(Array.from({ length: Math.max(siblings, 1) }, (_, index) => index));
  choices.add(current);
  return [...choices].sort((a, b) => a - b);
}

export function accountWeightChoices(current: number): ReadonlyArray<number> {
  return [...new Set([...WEIGHT_PRESETS, current])].sort((a, b) => a - b);
}
