import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@noli/client-runtime/state/provider-instance-display";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";

import type {
  ModelCapabilities,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  ServerConfig as NoliServerConfig,
} from "@noli/contracts";
import {
  accountIdOfInstance,
  isAutoModelSelection,
  isManagedDriverAllowed,
  isProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
} from "@noli/contracts";
import {
  buildExplicitProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
} from "@noli/shared/model";
import { resolveModelShortName } from "@noli/client-runtime/provider-clients";
import {
  accountChoiceFor,
  pickerProviders,
  routesAccounts,
  selectionOnInstance,
  type AccountChoice,
} from "./any-account-picker";
import { resolveProvidersForCwd } from "@noli/client-runtime/providerSkills";
import { resolveUnstartedThreadModelSelection } from "@noli/client-runtime/state/unstarted-thread-model";

/** The contracts `disallowedProviderMessage` English, as translatable sentences. */
function disallowedProviderText(organization: string | undefined, label: string): string {
  return organization === undefined
    ? m(msg`Your organization policy does not allow the ${{ label }} provider.`)
    : m(msg`${{ organization }}'s policy does not allow the ${{ label }} provider.`);
}
export type ModelOption = {
  readonly key: string;
  /** The catalog slug. `selection.model` can be a saved alias of it; hide and favorite by slug. */
  readonly slug: string;
  readonly label: string;
  readonly shortName?: string;
  readonly subtitle: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerDriver: string;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly providerIconUrl?: string | undefined;
  readonly providerBadge?: {
    readonly displayName: string;
    readonly accentColor?: string;
    readonly showBadge: boolean;
  };
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly isUnavailable?: boolean;
  readonly isHidden?: boolean;
  readonly canHide?: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly selection: ModelSelection;
  readonly providerUpdateRequired?: ProviderUpdateRequired;
  readonly providerSubProviders?: NoliServerConfig["providers"][number]["subProviders"];
};

type ProviderUpdateRequired = Pick<
  NoliServerConfig["providers"][number],
  "driver" | "updateRequiredModels" | "versionAdvisory"
>;

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly models: ReadonlyArray<ModelOption>;
  readonly updateRequired?: ProviderUpdateRequired;
  readonly subProviders?: ModelOption["providerSubProviders"];
};

function providerDisplayLabel(provider: {
  readonly displayName?: string | undefined;
  readonly driver: string;
  readonly instanceId: string;
}): string {
  if (provider.displayName) return provider.displayName;
  if (provider.driver === "codex") return "Codex";
  if (provider.driver === "claudeAgent") return "Claude";
  if (provider.driver === "pi") return "Pi";
  return provider.instanceId;
}

function isProviderEnabledForProject(
  config: NoliServerConfig | null | undefined,
  provider:
    | { readonly instanceId: ModelSelection["instanceId"]; readonly enabled: boolean }
    | undefined,
  projectId: ProjectId | null,
): boolean {
  if (!provider) {
    return false;
  }
  return config?.settings
    ? resolveProjectProviderInstanceEnabled(config.settings, projectId, provider.instanceId)
    : provider.enabled;
}

function isProjectDisabledOverride(
  config: NoliServerConfig | null | undefined,
  instanceId: ModelSelection["instanceId"],
  projectId: ProjectId | null,
): boolean {
  if (!projectId || !config?.settings) {
    return false;
  }
  return (
    config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]
      ?.enabled === false
  );
}

function isDisabledForProject(
  config: NoliServerConfig | null | undefined,
  provider:
    | { readonly instanceId: ModelSelection["instanceId"]; readonly enabled: boolean }
    | undefined,
  instanceId: ModelSelection["instanceId"],
  projectId: ProjectId | null,
): boolean {
  if (isProjectDisabledOverride(config, instanceId, projectId)) {
    return true;
  }
  return provider !== undefined && !isProviderEnabledForProject(config, provider, projectId);
}

function selectionDriver(
  config: NoliServerConfig | null | undefined,
  instanceId: ModelSelection["instanceId"],
): string | undefined {
  return (
    config?.providers.find((candidate) => candidate.instanceId === instanceId)?.driver ??
    config?.settings?.providerInstances[instanceId]?.driver
  );
}

/** Whether the environment's managed policy leaves this driver out; the server refuses its turns. */
function isDriverDisallowed(
  config: NoliServerConfig | null | undefined,
  driver: string | undefined,
) {
  // Most environments have no policy, and the driver kind check runs a schema per provider.
  const policy = config?.managedPolicy;
  return (
    policy !== undefined &&
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(policy, driver)
  );
}

function normalizeSelectionOptions(
  selection: ModelSelection,
  capabilities: ModelCapabilities | null,
): ModelSelection {
  if (!capabilities) {
    return selection;
  }
  if (!selection.options?.length) {
    return { instanceId: selection.instanceId, model: selection.model };
  }
  const options = buildExplicitProviderOptionSelectionsFromDescriptors(
    getProviderOptionDescriptors({
      caps: capabilities,
      selections: selection.options,
    }),
    selection.options,
  );
  return options
    ? { ...selection, options }
    : {
        instanceId: selection.instanceId,
        model: selection.model,
      };
}

const configsForCwd = new WeakMap<NoliServerConfig, Map<string | null, NoliServerConfig>>();

/**
 * The config as a project at `cwd` sees it, with that project's own provider models. The same
 * config and cwd give the same object, so options built from it stay cached.
 */
export function serverConfigForCwd<C extends NoliServerConfig | null | undefined>(
  config: C,
  cwd: string | null,
): C {
  if (!config) return config;
  let byCwd = configsForCwd.get(config);
  if (!byCwd) {
    byCwd = new Map();
    configsForCwd.set(config, byCwd);
  }
  let resolved = byCwd.get(cwd);
  if (!resolved) {
    const providers = resolveProvidersForCwd(config.providers, cwd);
    resolved = providers === config.providers ? config : { ...config, providers };
    byCwd.set(cwd, resolved);
  }
  return resolved as C;
}

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findSelectedModel(
  provider: NoliServerConfig["providers"][number] | undefined,
  model: string,
) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/** Require explicit projectId or null so omissions cannot bypass project provider disablement. */
export function isModelSelectionUnavailable(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection | null | undefined,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) {
    return false;
  }
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  if (isDisabledForProject(config, provider, selection.instanceId, projectId)) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (isDriverDisallowed(config, driver)) {
    return true;
  }
  return (
    driver === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !findSelectedModel(provider, selection.model))
  );
}

export function describeUnavailableModelSelection(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection,
  projectId: ProjectId | null,
): { readonly title: string; readonly detail: string } {
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const driver = selectionDriver(config, selection.instanceId);
  if (isDriverDisallowed(config, driver)) {
    const label = providerDisplayLabel({
      driver: driver ?? selection.instanceId,
      displayName:
        provider?.displayName ??
        config?.settings?.providerInstances[selection.instanceId]?.displayName,
      instanceId: selection.instanceId,
    });
    return {
      title: m(msg("Provider not allowed")),
      detail: m(
        msg`${{ message: disallowedProviderText(config?.managedPolicy?.organization, label) }} Choose another model.`,
      ),
    };
  }
  return isDisabledForProject(config, provider, selection.instanceId, projectId)
    ? {
        title: m(msg("Model turned off for this project")),
        detail: m(msg("Turn it back on from web or desktop, or choose another model.")),
      }
    : {
        title: m(msg`${{ provider: "Antigravity" }} model unavailable`),
        detail: m(
          msg`Set up ${{ provider: "Antigravity" }} on web or desktop, or choose another model.`,
        ),
      };
}

export function resolveSelectableModelSelection(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  // Auto is no model of its own: a draft saved on it falls back to a real one, config or not.
  if (selection !== null && isAutoModelSelection(selection)) return null;
  if (!selection || !config) {
    return selection;
  }
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (driver === "antigravity") {
    return isProjectDisabledOverride(config, selection.instanceId, projectId) ? null : selection;
  }
  return provider &&
    isProviderEnabledForProject(config, provider, projectId) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated"
    ? selection
    : null;
}

export function resolveDefaultableModelSelection(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  const usable = resolveSelectableModelSelection(config, selection, projectId);
  if (!usable || !config) {
    return usable;
  }
  const provider = config.providers.find((candidate) => candidate.instanceId === usable.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === usable.model);
  return provider?.driver !== "antigravity" && model?.isLegacy === true ? null : usable;
}

export function resolveNewTaskModelSelection(input: {
  readonly draftSelection: ModelSelection | null;
  readonly projectDefaultSelection: ModelSelection | null;
  readonly stickySelection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<ModelOption>;
}): ModelSelection | null {
  return (
    input.draftSelection ??
    input.projectDefaultSelection ??
    input.stickySelection ??
    input.modelOptions.find((option) => option.isDefault && !option.isUnavailable)?.selection ??
    input.modelOptions.find((option) => !option.isUnavailable)?.selection ??
    null
  );
}

/**
 * A new task's default when nothing picks one: the options' own default, from the options built
 * with nothing picked. Worked out apart from them, so the account a usage fallback then moves it to
 * can join the options without changing it (as the desktop's
 * `resolveProjectDefaultProviderModelSelection`).
 */
export function implicitNewTaskModelSelection(
  config: NoliServerConfig | null | undefined,
  projectId: ProjectId | null,
): ModelSelection | null {
  return resolveNewTaskModelSelection({
    draftSelection: null,
    projectDefaultSelection: null,
    stickySelection: null,
    modelOptions: buildModelOptions(config, null, undefined, projectId),
  });
}

/** The thread's model, or the first usable one when its unstarted seed's agent can't run. */
export function resolveThreadModelSelection(
  config: NoliServerConfig | null | undefined,
  thread: Parameters<typeof resolveUnstartedThreadModelSelection>[0] & {
    readonly projectId: ProjectId;
  },
): ModelSelection {
  return resolveUnstartedThreadModelSelection(thread, config?.providers ?? [], () =>
    resolveNewTaskModelSelection({
      draftSelection: null,
      projectDefaultSelection: null,
      stickySelection: null,
      modelOptions: buildModelOptions(config, null, undefined, thread.projectId),
    }),
  );
}

// Rows built after a pick on another instance carry no options for the thread's own model.
export function withStoredThreadModelOptions(
  selection: ModelSelection,
  stored: ModelSelection,
): ModelSelection {
  if (
    (selection.options?.length ?? 0) > 0 ||
    !stored.options?.length ||
    selection.instanceId !== stored.instanceId ||
    selection.model !== stored.model
  ) {
    return selection;
  }
  return { ...selection, options: stored.options };
}

// A config is replaced, never changed, when the server pushes one. Thread screens, drafts and
// settings each rebuild options for every model it offers, hundreds with some providers.
const modelOptionsCache = new WeakMap<NoliServerConfig, Map<string, ReadonlyArray<ModelOption>>>();

/**
 * `alsoPicked` is a selection to list beside the picked one, with its own row: the one a new task's
 * usage fallback moved it to, so it keeps its controls even when that model is hidden there.
 */
export function buildModelOptions(
  config: NoliServerConfig | null | undefined,
  fallbackModelSelection: ModelSelection | null,
  providerInstanceId: ModelSelection["instanceId"] | undefined,
  projectId: ProjectId | null,
  includeHidden = false,
  alsoPicked?: ModelSelection,
): ReadonlyArray<ModelOption> {
  if (!config) {
    return computeModelOptions(
      config,
      fallbackModelSelection,
      providerInstanceId,
      projectId,
      includeHidden,
      alsoPicked,
    );
  }
  let byArguments = modelOptionsCache.get(config);
  if (!byArguments) {
    byArguments = new Map();
    modelOptionsCache.set(config, byArguments);
  }
  const key = JSON.stringify([
    fallbackModelSelection,
    providerInstanceId ?? null,
    projectId,
    includeHidden,
    alsoPicked ?? null,
  ]);
  let options = byArguments.get(key);
  if (!options) {
    options = computeModelOptions(
      config,
      fallbackModelSelection,
      providerInstanceId,
      projectId,
      includeHidden,
      alsoPicked,
    );
    byArguments.set(key, options);
  }
  return options;
}

/**
 * Whether a picker offers a provider's models: it matches the thread's locked provider, the
 * policy and the project allow it, it is installed and signed in, and it is available.
 */
function offeredProvider(
  config: NoliServerConfig | null | undefined,
  providerInstanceId: ModelSelection["instanceId"] | undefined,
  projectId: ProjectId | null,
): (provider: NoliServerConfig["providers"][number]) => boolean {
  const lockedProvider = config?.providers.find(
    (provider) => provider.instanceId === providerInstanceId,
  );
  const matchesLockedProvider = (provider: NoliServerConfig["providers"][number]) => {
    if (providerInstanceId === undefined || provider.instanceId === providerInstanceId) return true;
    if (!lockedProvider || provider.driver !== lockedProvider.driver) return false;
    const groupKey = lockedProvider.continuation?.groupKey;
    if (groupKey) return provider.continuation?.groupKey === groupKey;
    return provider.driver !== "antigravity";
  };
  return (provider) =>
    // An account turned off can't run, whatever its project settings say.
    (accountIdOfInstance(provider.instanceId) === undefined || provider.enabled) &&
    matchesLockedProvider(provider) &&
    !isDriverDisallowed(config, provider.driver) &&
    isProviderEnabledForProject(config, provider, projectId) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    !(provider.driver === "antigravity" && provider.availability === "unavailable");
}

/**
 * The model sheet's Account choice for a selection, as the desktop's: an account or Automatic is
 * offered where the picker would offer its models, under the same lock, policy and project.
 */
export function buildAccountChoice(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection | null,
  providerInstanceId: ModelSelection["instanceId"] | undefined,
  projectId: ProjectId | null,
): AccountChoice | null {
  if (!config) return null;
  const isOffered = offeredProvider(config, providerInstanceId, projectId);
  return accountChoiceFor(config.providers, selection, (instanceId) => {
    const provider = config.providers.find((candidate) => candidate.instanceId === instanceId);
    if (provider === undefined || !isOffered(provider)) return false;
    // The same models a pick chooses among: an account that hides all of them has none to offer.
    const hidden = new Set(config.settings?.providerModelPreferences?.[instanceId]?.hiddenModels);
    return provider.models.some((model) => model.isCustom === true || !hidden.has(model.slug));
  });
}

/** The selection an Account pick makes, choosing among the models the account shows. */
export function selectionOnAccount(
  config: NoliServerConfig | null | undefined,
  selection: ModelSelection,
  instanceId: ModelSelection["instanceId"],
): ModelSelection | null {
  if (!config) return null;
  const hidden = new Set(config.settings?.providerModelPreferences?.[instanceId]?.hiddenModels);
  return selectionOnInstance(config.providers, selection, instanceId, hidden);
}

function computeModelOptions(
  config: NoliServerConfig | null | undefined,
  fallbackModelSelection: ModelSelection | null,
  providerInstanceId: ModelSelection["instanceId"] | undefined,
  projectId: ProjectId | null,
  includeHidden: boolean,
  alsoPicked: ModelSelection | undefined,
): ReadonlyArray<ModelOption> {
  const selectionPicked = fallbackModelSelection ?? undefined;
  const options = new Map<string, ModelOption>();
  const isOffered = offeredProvider(config, providerInstanceId, projectId);
  const registryAgentId = (instanceId: ModelSelection["instanceId"]) => {
    const configValue = config?.settings?.providerInstances[instanceId]?.config;
    if (configValue === null || typeof configValue !== "object") return undefined;
    const agentId = "agentId" in configValue ? configValue.agentId : undefined;
    return "source" in configValue && configValue.source === "local"
      ? undefined
      : typeof agentId === "string"
        ? agentId.trim() || undefined
        : undefined;
  };
  const badgeEntryOf = (provider: NoliServerConfig["providers"][number]) => ({
    driverKind: provider.driver,
    enabled: provider.enabled,
    acpRegistryAgentId: registryAgentId(provider.instanceId),
  });
  const badgeEntries = (config?.providers ?? []).map(badgeEntryOf);
  // As the desktop's `pickerShowsInstanceBadge`: a harness's accounts don't make its own entry
  // need a badge, as only a picked account shows beside it.
  const nonAccountBadgeEntries = (config?.providers ?? [])
    .filter((provider) => accountIdOfInstance(provider.instanceId) === undefined)
    .map(badgeEntryOf);
  const providerBadgeFor = (instanceId: ModelSelection["instanceId"]) => {
    const snapshot = config?.providers.find((provider) => provider.instanceId === instanceId);
    const instance = config?.settings?.providerInstances[instanceId];
    const driver = snapshot?.driver ?? instance?.driver;
    if (!driver) return undefined;
    const accentColor = normalizeProviderAccentColor(
      snapshot?.accentColor ?? instance?.accentColor,
    );
    return {
      displayName: resolveProviderInstanceDisplayName({
        instanceId,
        driver,
        displayName: snapshot?.displayName ?? instance?.displayName,
      }),
      ...(accentColor ? { accentColor } : {}),
      showBadge: shouldShowInstanceBadge(
        {
          driverKind: driver,
          accentColor,
          acpRegistryAgentId: registryAgentId(instanceId),
          enabled: snapshot?.enabled ?? instance?.enabled ?? false,
        },
        accountIdOfInstance(instanceId) === undefined ? nonAccountBadgeEntries : badgeEntries,
      ),
    };
  };

  // A routed harness is offered once, as on the desktop; an account shows only when it is picked.
  const offered = pickerProviders(
    config?.providers ?? [],
    [
      ...(fallbackModelSelection ? [fallbackModelSelection.instanceId] : []),
      ...(alsoPicked ? [alsoPicked.instanceId] : []),
    ],
    (provider) => isOffered(provider) && provider.models.length > 0,
  );
  for (const provider of offered) {
    if (!isOffered(provider)) continue;

    const providerLabel = providerDisplayLabel(provider);
    const snapshotBadge = providerBadgeFor(provider.instanceId);
    // The "Any … account" entry goes by the harness's plain name, here as in its group.
    const providerBadge =
      snapshotBadge && routesAccounts(provider)
        ? { ...snapshotBadge, displayName: providerLabel }
        : snapshotBadge;
    const updateRequired = provider.updateRequiredModels?.length
      ? {
          driver: provider.driver,
          updateRequiredModels: provider.updateRequiredModels,
          ...(provider.versionAdvisory ? { versionAdvisory: provider.versionAdvisory } : {}),
        }
      : undefined;
    const preferences = config?.settings?.providerModelPreferences?.[provider.instanceId];
    const hiddenModels = new Set(preferences?.hiddenModels ?? []);
    const order = new Map((preferences?.modelOrder ?? []).map((slug, index) => [slug, index]));
    const models = provider.models.filter(
      (model) => includeHidden || model.isCustom || !hiddenModels.has(model.slug),
    );
    if (order.size > 0)
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      const shortName = resolveModelShortName(model, provider.driver);
      options.set(key, {
        key,
        slug: model.slug,
        label: model.name,
        ...(shortName ? { shortName } : {}),
        subtitle: model.subProvider ?? "",
        providerKey: provider.instanceId,
        providerLabel,
        providerDriver: provider.driver,
        providerBadge,
        ...(provider.supportedRuntimeModes === undefined
          ? {}
          : { supportedRuntimeModes: provider.supportedRuntimeModes }),
        ...(provider.iconUrl ? { providerIconUrl: provider.iconUrl } : {}),
        isHidden: !model.isCustom && hiddenModels.has(model.slug),
        canHide: !model.isCustom,
        isDefault: model.isDefault === true,
        isLegacy: model.isLegacy === true,
        ...(updateRequired ? { providerUpdateRequired: updateRequired } : {}),
        ...(provider.subProviders?.length ? { providerSubProviders: provider.subProviders } : {}),
        capabilities: model.capabilities,
        selection: normalizeSelectionOptions(
          {
            instanceId: provider.instanceId,
            model: model.slug,
          },
          model.capabilities,
        ),
      });
    }
  }

  // Each picked selection keeps a row of its own. Auto is no model: a draft saved on it gets no
  // "auto" row.
  for (const fallbackModelSelection of [selectionPicked, alsoPicked]) {
    if (
      !fallbackModelSelection ||
      isAutoModelSelection(fallbackModelSelection) ||
      (providerInstanceId !== undefined && fallbackModelSelection.instanceId !== providerInstanceId)
    )
      continue;
    const provider = config?.providers.find(
      (candidate) => candidate.instanceId === fallbackModelSelection.instanceId,
    );
    const model = findSelectedModel(provider, fallbackModelSelection.model);
    const slug = model?.slug ?? fallbackModelSelection.model;
    const key = `${fallbackModelSelection.instanceId}:${slug}`;
    const existing = options.get(key);
    if (existing) {
      options.set(key, {
        ...existing,
        selection:
          existing.providerDriver === "antigravity"
            ? fallbackModelSelection
            : normalizeSelectionOptions(fallbackModelSelection, existing.capabilities),
      });
    } else if (
      // A hidden model adds no row, except the one a usage fallback runs on. Hidden models are
      // saved by slug, also for a saved alias.
      fallbackModelSelection === alsoPicked ||
      model?.isCustom ||
      !config?.settings?.providerModelPreferences?.[
        fallbackModelSelection.instanceId
      ]?.hiddenModels?.includes(slug)
    ) {
      const instanceConfig = config?.settings?.providerInstances[fallbackModelSelection.instanceId];
      const providerDriver =
        provider?.driver ?? instanceConfig?.driver ?? fallbackModelSelection.instanceId;
      // The "Any … account" entry goes by the harness's plain name here too.
      const routed = provider !== undefined && routesAccounts(provider);
      const providerLabel = providerDisplayLabel({
        driver: providerDriver,
        displayName: routed ? undefined : (provider?.displayName ?? instanceConfig?.displayName),
        instanceId: fallbackModelSelection.instanceId,
      });
      const shortName = model
        ? resolveModelShortName(model, isProviderDriverKind(providerDriver) ? providerDriver : null)
        : undefined;
      options.set(key, {
        key,
        slug,
        label: model?.name ?? fallbackModelSelection.model,
        ...(shortName ? { shortName } : {}),
        subtitle: model?.subProvider ?? "",
        providerKey: fallbackModelSelection.instanceId,
        providerLabel,
        providerDriver,
        providerBadge: (() => {
          const badge = providerBadgeFor(fallbackModelSelection.instanceId);
          return badge && routed ? { ...badge, displayName: providerLabel } : badge;
        })(),
        isDefault: false,
        isLegacy: model?.isLegacy === true,
        ...(isModelSelectionUnavailable(config, fallbackModelSelection, projectId) ||
        (provider !== undefined && !isProviderEnabledForProject(config, provider, projectId)) ||
        provider?.updateRequiredModels?.some((gated) => gated.slug === slug)
          ? { isUnavailable: true }
          : {}),
        capabilities: model?.capabilities ?? null,
        selection: fallbackModelSelection,
      });
    }
  }

  return [...options.values()];
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<
    string,
    {
      providerLabel: string;
      models: ModelOption[];
      updateRequired: ProviderUpdateRequired | undefined;
      subProviders: ModelOption["providerSubProviders"];
    }
  >();
  for (const option of options) {
    const existing = groups.get(option.providerKey);
    if (existing) {
      existing.models.push(option);
      existing.updateRequired ??= option.providerUpdateRequired;
      existing.subProviders ??= option.providerSubProviders;
    } else {
      groups.set(option.providerKey, {
        providerLabel: option.providerLabel,
        models: [option],
        updateRequired: option.providerUpdateRequired,
        subProviders: option.providerSubProviders,
      });
    }
  }

  return [...groups.entries()].map(([providerKey, group]) => ({
    providerKey,
    providerLabel: group.providerLabel,
    models: group.models,
    ...(group.updateRequired ? { updateRequired: group.updateRequired } : {}),
    ...(group.subProviders ? { subProviders: group.subProviders } : {}),
  }));
}
