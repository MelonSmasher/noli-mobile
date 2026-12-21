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
  isUsable: (provider: P) => boolean = () => true,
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
    // A picked account takes the harness's place while it can run; one turned off or signed out
    // keeps the harness offered beside it, so the thread can leave it.
    if (
      pinned.length > 0 &&
      !selectedInstanceIds.includes(provider.instanceId) &&
      pinned.some(isUsable)
    ) {
      return pinned;
    }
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
  readonly automaticDisabled: boolean;
  readonly accounts: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly label: string;
    readonly disabled: boolean;
  }>;
  readonly current: ProviderInstanceId;
}

/**
 * The desktop picker's Account choice: on a harness routed across at least two accounts that are
 * on, Automatic or one account for the thread. An entry the picker wouldn't offer (`isSelectable`)
 * is listed but disabled; null where nothing else can be picked.
 */
export function accountChoiceFor(
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "displayName" | "enabled">
  >,
  selection: ModelSelection | null,
  isSelectable: (instanceId: ProviderInstanceId) => boolean,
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
  // With one account on, there is no account to choose, but a selection pinned to an account can
  // still go back to Automatic.
  if (accounts.length < 2 && !isAccount(current)) return null;
  // The account the thread is on stays listed, checked, even once it is turned off.
  if (isAccount(current) && !accounts.includes(current)) accounts.push(current);
  const choice: AccountChoice = {
    automatic: automatic.instanceId,
    automaticDisabled: !isSelectable(automatic.instanceId),
    accounts: accounts.map((account) => ({
      instanceId: account.instanceId,
      label: resolveProviderInstanceDisplayName(account),
      disabled: !isSelectable(account.instanceId),
    })),
    current: current.instanceId,
  };
  // As on the desktop, the choice shows only where it can change something.
  const canChange =
    (automatic.instanceId !== current.instanceId && !choice.automaticDisabled) ||
    choice.accounts.some(
      (account) => account.instanceId !== current.instanceId && !account.disabled,
    );
  return canChange ? choice : null;
}

/**
 * The selection a pick of another account or Automatic makes, as the desktop's `pinAccount`: the
 * same model there, else that instance's default, else its first, leaving out models it hides.
 */
export function selectionOnInstance(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
  selection: ModelSelection,
  instanceId: ProviderInstanceId,
  hiddenSlugs: ReadonlySet<string> = new Set(),
): ModelSelection | null {
  const target = providers.find((provider) => provider.instanceId === instanceId);
  if (target === undefined) return null;
  // As the list: a custom model always shows, whatever the hidden list says.
  const shown = target.models.filter(
    (candidate) => candidate.isCustom === true || !hiddenSlugs.has(candidate.slug),
  );
  const model =
    shown.find((candidate) => candidate.slug === selection.model) ??
    shown.find((candidate) => candidate.isDefault === true) ??
    shown.find((candidate) => candidate.isLegacy !== true) ??
    shown[0];
  if (model === undefined) return null;
  return model.slug === selection.model
    ? { ...selection, instanceId }
    : { instanceId, model: model.slug };
}
