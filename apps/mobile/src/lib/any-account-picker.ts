import { resolveProviderInstanceDisplayName } from "@noli/client-runtime/state/provider-instance-display";
import {
  accountIdOfInstance,
  anyAccountDriverOf,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
} from "@noli/contracts";

type PickerProvider = Pick<ServerProvider, "instanceId" | "driver" | "displayName">;

const isAccount = (provider: Pick<ServerProvider, "instanceId">) =>
  accountIdOfInstance(provider.instanceId) !== undefined;

/** The server's "Any … account" entry for a harness: its id is the harness's own. */
export const routesAccounts = (provider: Pick<ServerProvider, "instanceId" | "driver">) =>
  anyAccountDriverOf(provider.instanceId) === provider.driver;

/**
 * The providers a model picker offers, as the desktop's `pickerProviderInstanceEntries`: a routed
 * harness is offered once, under its plain name ("Claude"), and routes each turn by its schedule.
 * An account the selection pins takes the harness's place.
 */
export function pickerProviders<P extends PickerProvider>(
  providers: ReadonlyArray<P>,
  selectedInstanceIds: ReadonlyArray<ProviderInstanceId>,
): P[] {
  return providers.flatMap((provider) => {
    if (isAccount(provider)) {
      const routed = providers.some(
        (candidate) => candidate.driver === provider.driver && routesAccounts(candidate),
      );
      return routed ? [] : [provider];
    }
    if (!routesAccounts(provider)) return [provider];
    const accounts = providers.filter(
      (candidate) => candidate.driver === provider.driver && isAccount(candidate),
    );
    if (accounts.length === 0) return [provider];
    const pinned = accounts.filter((account) => selectedInstanceIds.includes(account.instanceId));
    if (pinned.length > 0 && !selectedInstanceIds.includes(provider.instanceId)) return pinned;
    const displayName = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
    });
    return [{ ...provider, displayName }, ...pinned];
  });
}

export interface AccountChoice {
  /** The harness's "Any … account" entry: the schedule picks an account for each turn. */
  readonly automatic: ProviderInstanceId;
  readonly accounts: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly label: string;
    readonly disabled: boolean;
  }>;
  readonly current: ProviderInstanceId;
}

type ChoiceProvider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName" | "enabled" | "installed" | "auth" | "models"
>;

/**
 * The desktop picker's Account choice: on a harness routed across at least two accounts that are
 * on, Automatic or one account for the thread. Null where there is nothing to choose.
 */
export function accountChoiceFor(
  providers: ReadonlyArray<ChoiceProvider>,
  selection: ModelSelection | null,
): AccountChoice | null {
  if (selection === null) return null;
  const current = providers.find((provider) => provider.instanceId === selection.instanceId);
  if (current === undefined) return null;
  const automatic = providers.find(
    (provider) => provider.driver === current.driver && routesAccounts(provider),
  );
  if (automatic === undefined) return null;
  const accounts = providers.filter(
    (provider) => provider.driver === current.driver && isAccount(provider) && provider.enabled,
  );
  if (accounts.length < 2) return null;
  return {
    automatic: automatic.instanceId,
    accounts: accounts.map((account) => ({
      instanceId: account.instanceId,
      label: resolveProviderInstanceDisplayName(account),
      // An account that can't run a turn yet stays listed, as on the desktop, but can't be picked.
      disabled:
        !account.installed ||
        account.auth.status !== "authenticated" ||
        account.models.length === 0,
    })),
    current: current.instanceId,
  };
}

/**
 * The selection a pick of another account or Automatic makes, as the desktop's `pinAccount`: the
 * same model there, else that instance's default, else its first.
 */
export function selectionOnInstance(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
  selection: ModelSelection,
  instanceId: ProviderInstanceId,
): ModelSelection | null {
  const target = providers.find((provider) => provider.instanceId === instanceId);
  if (target === undefined) return null;
  const model =
    target.models.find((candidate) => candidate.slug === selection.model) ??
    target.models.find((candidate) => candidate.isDefault === true) ??
    target.models[0];
  if (model === undefined) return null;
  return model.slug === selection.model
    ? { ...selection, instanceId }
    : { instanceId, model: model.slug };
}
