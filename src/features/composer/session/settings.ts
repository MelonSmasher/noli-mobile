import type {
  ApprovalMode,
  LiveState,
  ModelCatalog,
  ModelOption,
  NativeSetting,
  PrewalkOverride,
  ThreadSettings,
  ThreadSummary,
  UiCommand,
} from "@melonsmasher/noli-contracts";
import { fuzzyFilter } from "@melonsmasher/noli-presentation/composer";
import { compactNumber } from "@melonsmasher/noli-presentation/metrics";

import type { ModelSort } from "../preferences";
import type { ApprovalDefault } from "./useApprovalDefault";

/*
 * The composer's session settings (desktop `chat-defaults.ts`, `labels.ts`,
 * `model-roles.ts`, `native-settings.ts` and the derivations of
 * `SessionControls.svelte`): pure functions of the thread's settings, the
 * machine's model catalog, the routing policy and the live state.
 */

// ---------------------------------------------------------------------------
// Chat defaults (desktop chat-defaults.ts)
// ---------------------------------------------------------------------------

export const AUTO_MODEL = "auto";
export const AUTO_EFFORT = "auto";

/** Picker/global policy spelling differs from OMP's native no-thinking ABI. */
export function canonicalEffort(effort: string): string {
  return effort === "off" ? "none" : effort;
}

export function nativeEffort(effort: string): string {
  return effort === "none" ? "off" : effort;
}

export interface ChatChoices {
  readonly model: boolean;
  readonly thinking: boolean;
}

/** Draft is durable first-turn eligibility, even if a native session was prewarmed. */
export function chatAutoModelAvailable(
  thread: Pick<ThreadSummary, "state" | "presentation"> | null | undefined,
): boolean {
  return thread?.state === "draft" && !thread.presentation?.auto_model;
}

export function chatModel(
  catalog: ModelCatalog | null,
  selection: string | null | undefined,
): ModelOption | null {
  const id = selection?.startsWith("@")
    ? catalog?.roles.find((role) => `@${role.name}` === selection)?.model
    : (selection ?? catalog?.roles.find((role) => role.name === "default")?.model);
  return catalog?.models.find((model) => model.id === id) ?? null;
}

/** The catalog already excludes disabled concrete efforts; Auto is never excluded. */
export function chatEfforts(model: ModelOption | null): string[] {
  return [
    AUTO_EFFORT,
    ...(model?.thinking_levels.map(canonicalEffort).filter((effort) => effort !== AUTO_EFFORT) ??
      []),
  ];
}

export function allowedChatEffort(
  model: ModelOption | null,
  effort: string | null | undefined,
): string {
  const canonical = canonicalEffort(effort ?? AUTO_EFFORT);
  if (model && !model.reasoning && canonical === "none") return canonical;
  return canonical === AUTO_EFFORT ||
    model?.thinking_levels.some((level) => canonicalEffort(level) === canonical)
    ? canonical
    : AUTO_EFFORT;
}

export function chatEffort(
  catalog: ModelCatalog | null,
  model: string | null | undefined,
  effort: string | null | undefined,
): string {
  return allowedChatEffort(
    chatModel(catalog, model),
    effort ?? catalog?.default_effort ?? AUTO_EFFORT,
  );
}

/** Resolve first-load/host defaults, or just reconcile a previously selected draft. */
export function chatSettingsForCatalog(
  settings: ThreadSettings,
  catalog: ModelCatalog | null,
  choices: ChatChoices,
  applyDefaults = false,
): ThreadSettings {
  const keepModel =
    (!applyDefaults || choices.model) &&
    !!settings.model &&
    (settings.model === AUTO_MODEL ||
      !catalog ||
      (catalog.refreshing && catalog.models.length === 0) ||
      !!chatModel(catalog, settings.model));
  const model = keepModel
    ? (settings.model ?? null)
    : applyDefaults &&
        !choices.model &&
        catalog?.auto_model_enabled &&
        (catalog.auto_model_default_for_new_threads ?? true)
      ? AUTO_MODEL
      : chatModel(catalog, null)
        ? "@default"
        : null;
  const thinking =
    applyDefaults && !choices.thinking
      ? (catalog?.default_effort ?? AUTO_EFFORT)
      : (settings.thinking ?? catalog?.default_effort ?? AUTO_EFFORT);
  // Missing catalog data is not evidence that an explicit saved choice is invalid.
  const effort =
    model === AUTO_MODEL
      ? AUTO_EFFORT
      : catalog && !(catalog.refreshing && catalog.models.length === 0 && keepModel)
        ? chatEffort(catalog, model, thinking)
        : canonicalEffort(thinking);
  return {
    ...settings,
    model,
    thinking: nativeEffort(effort),
    ...(model === AUTO_MODEL ? { prewalk: { ...settings.prewalk, enabled: false } } : {}),
  };
}

export function newChatSettings(profile: string, catalog: ModelCatalog | null): ThreadSettings {
  return chatSettingsForCatalog(
    {
      approval: "agent_default",
      model: null,
      thinking: AUTO_EFFORT,
      profile,
      auto_compaction: null,
      extended_context: null,
    },
    catalog,
    { model: false, thinking: false },
    true,
  );
}

/** A model switch retains the selected/default effort only if the destination allows it. */
export function chatSettingsForModel(
  settings: ThreadSettings,
  catalog: ModelCatalog | null,
  model: string | null,
): ThreadSettings {
  const effort =
    model === AUTO_MODEL
      ? AUTO_EFFORT
      : catalog
        ? chatEffort(catalog, model, settings.thinking)
        : canonicalEffort(settings.thinking ?? AUTO_EFFORT);
  return {
    ...settings,
    model,
    thinking: nativeEffort(effort),
    ...(model === AUTO_MODEL ? { prewalk: { ...settings.prewalk, enabled: false } } : {}),
  };
}

// ---------------------------------------------------------------------------
// Roles and approval (desktop model-roles.ts, labels.ts, native-settings.ts)
// ---------------------------------------------------------------------------

/** Native IDs stay stable; Settings and the dock use the same names and order. */
export const MODEL_ROLES = [
  {
    name: "default",
    label: "Main",
    description: "New conversations and the default for roles without an override.",
  },
  {
    name: "smol",
    label: "Fast",
    description: "Quick work; the inherited default for titles and commit messages.",
  },
  {
    name: "slow",
    label: "Deep thinking",
    description: "Difficult work requiring deeper reasoning.",
  },
  { name: "plan", label: "Planning", description: "Planning work before implementation." },
  {
    name: "judge",
    label: "Judge",
    description:
      "Chooses a new Auto thread’s model and classifies Auto thinking effort; also handles OMP judgment tasks.",
  },
  { name: "vision", label: "Vision", description: "Work involving images." },
  { name: "task", label: "Subagents", description: "The default for delegated agents." },
  { name: "advisor", label: "Advisor", description: "Background review and guidance." },
  { name: "tiny", label: "Small tasks", description: "Small utility tasks." },
  { name: "memory", label: "Memory", description: "Memory processing and consolidation." },
  {
    name: "commit",
    label: "Commit messages",
    description: "Generates local commit messages; inherits Fast, then Main.",
  },
  {
    name: "title",
    label: "Thread titles",
    description: "Generates conversation titles; inherits Fast, then Main.",
  },
] as const;

export type ConcreteApprovalMode = Exclude<ApprovalMode, "agent_default">;

/**
 * The modes a person can pick. `agent_default` (inherit the machine's OMP
 * setting) is the stored absence of a choice, never an option.
 */
export const APPROVAL_MODES: readonly ConcreteApprovalMode[] = [
  "always_ask",
  "writes_only",
  "never",
];

export const APPROVAL_LABEL: Record<ConcreteApprovalMode, string> = {
  always_ask: "Always ask",
  writes_only: "Write",
  never: "Yolo",
};

/** One-line explanations shown under each approval option, in plain words. */
export const APPROVAL_DESCRIPTION: Record<ConcreteApprovalMode, string> = {
  always_ask: "Ask before file changes and commands.",
  writes_only: "Auto-approve file changes, ask before commands.",
  never: "Allow commands, file changes and forge writes without asking.",
};

export function isConcreteApprovalMode(value: string): value is ConcreteApprovalMode {
  return (APPROVAL_MODES as readonly string[]).includes(value);
}

/** OMP's native names are distinct from Noli's persisted thread choices. */
export function nativeApprovalMode(value: unknown): ConcreteApprovalMode | null {
  switch (value) {
    case "always-ask":
      return "always_ask";
    case "write":
      return "writes_only";
    case "yolo":
      return "never";
    default:
      return null;
  }
}

/** Runtime reports win; inherited choices resolve from the selected machine's native profile. */
export function resolveApprovalMode(
  choice: ApprovalMode | null | undefined,
  setting: NativeSetting | null | undefined,
  reportedMode?: unknown,
): ConcreteApprovalMode | null {
  const live = nativeApprovalMode(reportedMode);
  if (live) return live;
  if (choice && choice !== "agent_default") return choice;
  if (!setting || setting.sensitive) return null;
  return nativeApprovalMode(setting.value ?? setting.default);
}

export function humanize(value: string): string {
  const label = value.replace(/[_-]/g, " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// ---------------------------------------------------------------------------
// Changes and commands
// ---------------------------------------------------------------------------

export type SessionChange =
  | { readonly kind: "model"; readonly model: string | null }
  | { readonly kind: "thinking"; readonly level: string }
  | { readonly kind: "approval"; readonly approval: ApprovalMode }
  | { readonly kind: "auto_compaction"; readonly enabled: boolean | null }
  | { readonly kind: "extended_context"; readonly enabled: boolean | null }
  | { readonly kind: "prewalk"; readonly prewalk: PrewalkOverride | null };

export type SessionChangeKind = SessionChange["kind"];

/**
 * The settings after a change before any thread exists (desktop pending chat):
 * a model switch keeps its effort only where the destination allows it, and
 * Auto clears effort and Prewalk.
 */
export function applySessionChange(
  settings: ThreadSettings,
  change: SessionChange,
  catalog: ModelCatalog | null,
): ThreadSettings {
  switch (change.kind) {
    case "model":
      return chatSettingsForModel(settings, catalog, change.model);
    case "thinking":
      return {
        ...settings,
        thinking:
          settings.model === AUTO_MODEL
            ? AUTO_EFFORT
            : nativeEffort(
                catalog ? chatEffort(catalog, settings.model, change.level) : change.level,
              ),
      };
    case "approval":
      return { ...settings, approval: change.approval };
    case "auto_compaction":
      return { ...settings, auto_compaction: change.enabled };
    case "extended_context":
      return { ...settings, extended_context: change.enabled };
    case "prewalk":
      return { ...settings, prewalk: change.prewalk };
  }
}

/**
 * The `session.*` command for a change. `profile` (an OMP profile id) moves a
 * not-yet-started thread to that profile with the model switch; `null` keeps it.
 */
export function sessionCommand(
  threadId: string,
  change: SessionChange,
  profile: string | null = null,
): UiCommand {
  switch (change.kind) {
    case "model":
      return {
        command: "session.set_model",
        thread_id: threadId,
        model: change.model,
        ...(profile !== null ? { profile } : {}),
      };
    case "thinking":
      return { command: "session.set_thinking", thread_id: threadId, level: change.level };
    case "approval":
      return { command: "session.set_approval", thread_id: threadId, approval: change.approval };
    case "auto_compaction":
      return {
        command: "session.set_auto_compaction",
        thread_id: threadId,
        enabled: change.enabled,
      };
    case "extended_context":
      return {
        command: "session.set_extended_context",
        thread_id: threadId,
        enabled: change.enabled,
      };
    case "prewalk":
      return { command: "session.set_prewalk", thread_id: threadId, prewalk: change.prewalk };
  }
}

/** The implementation model Prewalk planning runs under, while it plans. */
export function prewalkImplementationId(live: LiveState | null): string | null {
  return live?.process === "live"
    ? (live.statuses?.find((status) => status.key === "noli.prewalk-implementation")?.text ?? null)
    : null;
}

/**
 * The native level an effort pick sends: the saved (or live) model's allowed
 * effort, `auto` under Auto Inference (desktop `store.setThinking`).
 */
export function thinkingLevel(
  settings: ThreadSettings | null,
  catalog: ModelCatalog | null,
  live: LiveState | null,
  level: string,
): string {
  const selected =
    settings?.model ??
    prewalkImplementationId(live) ??
    (live?.process === "live" ? live.session?.model?.id : null) ??
    null;
  if (selected === AUTO_MODEL) return AUTO_EFFORT;
  return nativeEffort(catalog ? chatEffort(catalog, selected, level) : level);
}

/** The Prewalk override after one field changes; both inherited is no override. */
export function prewalkChange(
  settings: ThreadSettings | null,
  field: "enabled" | "target",
  value: boolean | string | null,
): SessionChange {
  const current = settings?.prewalk ?? null;
  const next: PrewalkOverride = {
    enabled: field === "enabled" ? (value as boolean | null) : (current?.enabled ?? null),
    target: field === "target" ? (value as string | null) : (current?.target ?? null),
  };
  return {
    kind: "prewalk",
    prewalk: next.enabled === null && next.target === null ? null : next,
  };
}

/** Changing approval now interrupts active agent work, so it needs a confirmation. */
export function workActive(
  thread: Pick<ThreadSummary, "activity"> | null,
  live: LiveState | null,
): boolean {
  if (live?.process !== "live") return false;
  const activity = thread?.activity;
  const session = live.session?.activity;
  return (
    activity === "starting" ||
    activity === "running" ||
    activity === "waiting" ||
    activity === "settling" ||
    activity === "needs_input" ||
    session === "starting" ||
    session === "running" ||
    session === "compacting" ||
    session === "retrying" ||
    live.running_tools.length > 0 ||
    [...live.subagents, ...(live.agent_controls?.agents ?? [])].some(
      (agent) =>
        agent.streaming ||
        agent.state === "running" ||
        agent.status === "running" ||
        agent.status === "pending",
    )
  );
}

export function approvalConfirmation(approval: ConcreteApprovalMode): string {
  return `Changing to ${APPROVAL_LABEL[approval]} will interrupt active agent work, including child agents, tools, and context maintenance, and restart the session. The agent will automatically be prompted to continue afterward.`;
}

// ---------------------------------------------------------------------------
// Context (desktop ContextControls.svelte)
// ---------------------------------------------------------------------------

export const AUTO_COMPACTION_DESCRIPTION =
  "OMP compacts context automatically before the context window fills.";
export const EXTENDED_CONTEXT_DESCRIPTION =
  "Uses each model's full context window. Premium long-context pricing may apply.";

export interface ContextPricingView {
  /** Published tiered pricing with a positive threshold. */
  readonly verified: boolean;
  readonly aboveTokens: number | null;
  readonly note: string;
}

/** What Extended context costs on `model`, from its published context pricing. */
export function contextPricing(model: ModelOption | null): ContextPricingView {
  const metadata = model?.context_pricing ?? null;
  const above = metadata?.above_tokens;
  if (
    metadata?.pricing === "tiered" &&
    typeof above === "number" &&
    Number.isFinite(above) &&
    above > 0
  ) {
    return {
      verified: true,
      aboveTokens: above,
      note: `Standard pricing up to ${compactNumber(above).toUpperCase()} input tokens; Extended context uses the full window`,
    };
  }
  return {
    verified: false,
    aboveTokens: null,
    note: metadata?.pricing === "flat" ? "No published context premium" : "Context pricing unknown",
  };
}

/** The routing policy's context defaults (machine or fleet `RoutingPolicyDto`). */
export interface ContextPolicy {
  readonly auto_compaction?: boolean;
  readonly extended_context?: boolean;
}

/** The thread's choice, else the gateway policy, else the built-in default (on). */
export function effectiveAutoCompaction(
  settings: ThreadSettings | null,
  policy: ContextPolicy | null,
): boolean {
  return settings?.auto_compaction ?? policy?.auto_compaction ?? true;
}

/** The thread's choice, else the gateway policy, else the built-in default (off). */
export function effectiveExtendedContext(
  settings: ThreadSettings | null,
  policy: ContextPolicy | null,
): boolean {
  return settings?.extended_context ?? policy?.extended_context ?? false;
}

// ---------------------------------------------------------------------------
// Model picker rows
// ---------------------------------------------------------------------------

export type ModelPane = "favorites" | "roles" | `provider:${string}`;

export interface PickerOption {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
  /** Provider families for marks; empty for roles without a model and for efforts. */
  readonly providers: readonly string[];
  /** Where a search hit lives, opened after choosing it. */
  readonly destination?: ModelPane;
  readonly disabled: boolean;
}

export interface PaneItem {
  readonly pane: ModelPane;
  readonly label: string;
  /** Provider family for a provider pane. */
  readonly provider: string | null;
}

const providersOf = (provider: string | undefined) => (provider ? provider.split(", ") : []);
const byName = (a: ModelOption, b: ModelOption) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });

/** `custom` is the machine's own order; the others re-sort it. */
export function sortModels(models: readonly ModelOption[], sort: ModelSort): ModelOption[] {
  switch (sort) {
    case "custom":
      return [...models];
    case "name":
      return [...models].sort(byName);
    case "context":
      return [...models].sort(
        (a, b) => (b.context_window ?? 0) - (a.context_window ?? 0) || byName(a, b),
      );
    case "provider":
      return [...models].sort((a, b) => a.provider.localeCompare(b.provider) || byName(a, b));
  }
}

export function modelPanes(catalog: ModelCatalog | null): PaneItem[] {
  const providers = [
    ...new Set((catalog?.models ?? []).flatMap((model) => providersOf(model.provider))),
  ].sort((a, b) => a.localeCompare(b));
  return [
    { pane: "roles", label: "Roles", provider: null },
    { pane: "favorites", label: "Favorites", provider: null },
    ...providers.map((provider) => ({
      pane: `provider:${provider}` as const,
      label: `${provider} models`,
      provider,
    })),
  ];
}

interface Row {
  readonly option: PickerOption;
  readonly fields: readonly string[];
}

function modelRows(catalog: ModelCatalog | null, sort: ModelSort, canManual: boolean): Row[] {
  const favorites = new Set(catalog?.favorites ?? []);
  return sortModels(catalog?.models ?? [], sort).map((model) => ({
    option: {
      value: model.id,
      label: model.name,
      detail: `${model.provider}${model.context_window ? ` · ${compactNumber(model.context_window)} context` : ""}${model.reasoning ? " · reasoning" : ""}`,
      providers: providersOf(model.provider),
      destination: favorites.has(model.id)
        ? "favorites"
        : `provider:${providersOf(model.provider)[0] ?? ""}`,
      disabled: !canManual,
    },
    fields: [model.name, model.id, model.provider],
  }));
}

function roleRows(catalog: ModelCatalog | null, canManual: boolean): Row[] {
  const ready = catalog?.fetched_ms != null;
  return MODEL_ROLES.map((definition) => {
    const role = catalog?.roles.find((item) => item.name === definition.name);
    const model = catalog?.models.find((item) => item.id === role?.model);
    const resolved =
      ready && model
        ? `${model.name}${role?.thinking ? ` · ${humanize(canonicalEffort(role.thinking))}` : ""}`
        : ready
          ? "Unavailable on this machine"
          : "Waiting for effective catalog";
    return {
      option: {
        value: `@${definition.name}`,
        label: definition.label,
        detail: `@${definition.name} · ${resolved}`,
        providers: providersOf(model?.provider),
        destination: "roles",
        disabled: !canManual || !ready || !model,
      },
      fields: [
        definition.label,
        `@${definition.name}`,
        definition.description,
        role?.model ?? "",
        model?.name ?? "",
      ],
    };
  });
}

export const AUTO_MODEL_OPTION: PickerOption = {
  value: AUTO_MODEL,
  label: "Auto Inference",
  detail: "One-time model + effort choice · this machine’s frontier",
  providers: [],
  disabled: false,
};

export interface ModelListInput {
  readonly catalog: ModelCatalog | null;
  readonly sort: ModelSort;
  readonly pane: ModelPane;
  readonly query: string;
  readonly canManualModel: boolean;
  readonly canAutoModel: boolean;
  readonly selectingAutoModel: boolean;
}

/** The model picker's rows: a search spans every model and role, whatever the pane. */
export function modelOptions(input: ModelListInput): PickerOption[] {
  if (input.selectingAutoModel) return input.canAutoModel ? [AUTO_MODEL_OPTION] : [];
  const models = modelRows(input.catalog, input.sort, input.canManualModel);
  if (input.query.trim() !== "") {
    // Each model has one search instance: Favorites wins over provider panes.
    return fuzzyFilter(
      [...models, ...roleRows(input.catalog, input.canManualModel)],
      input.query,
      (row) => row.fields,
    ).map((row) => row.option);
  }
  if (input.pane === "roles")
    return roleRows(input.catalog, input.canManualModel).map((r) => r.option);
  if (input.pane === "favorites") {
    const favorites = new Set(input.catalog?.favorites ?? []);
    return models.filter((row) => favorites.has(row.option.value)).map((row) => row.option);
  }
  const provider = input.pane.slice("provider:".length);
  return models
    .filter((row) => row.option.providers.includes(provider))
    .map((row) => ({ ...row.option, providers: [provider] }));
}

/** Status lines under the model list (catalog state, empty search, empty pane). */
export function modelNotes(input: ModelListInput, options: readonly PickerOption[]): string[] {
  const notes: string[] = [];
  const { catalog } = input;
  if (catalog?.error) notes.push(catalog.error);
  else if (!catalog?.fetched_ms) notes.push("Listing models…");
  if (input.selectingAutoModel) return notes;
  const query = input.query.trim();
  if (query !== "") {
    if (options.length === 0) notes.push(`No models match “${query}”.`);
  } else if (input.pane !== "roles" && options.length === 0 && catalog?.fetched_ms) {
    notes.push(
      input.pane === "favorites"
        ? "Choose favorites in Models & accounts."
        : "No visible models from this provider.",
    );
  }
  return notes;
}

/** Exact or provider-qualified ids a policy target names (desktop `pickerIds`). */
export function pickerIds(model: string, options: readonly { id: string }[]): string[] {
  const matches = [
    ...new Set(
      options
        .filter(
          (option) => option.id === model || option.id.slice(option.id.indexOf("/") + 1) === model,
        )
        .map((option) => option.id),
    ),
  ];
  const qualified = matches.filter((id) => id !== model);
  return qualified.length ? qualified : matches.length ? matches : [model];
}

// ---------------------------------------------------------------------------
// Session view (desktop SessionControls derivations)
// ---------------------------------------------------------------------------

export type PickerKind = "model" | "effort" | "approval" | "context" | "prewalk";
export type SessionDisabled = Readonly<Record<PickerKind, boolean>>;

/** Live sessions switch models / efforts only with the capability; others always can. */
export function canManualModel(live: LiveState | null): boolean {
  return live?.process !== "live" || live.capabilities.includes("model_switch");
}

export function canChangeThinking(live: LiveState | null): boolean {
  return live?.process !== "live" || live.capabilities.includes("thinking_levels");
}

export interface DisabledInput {
  readonly online: boolean;
  readonly thread: ThreadSummary | null;
  readonly live: LiveState | null;
  readonly catalog: ModelCatalog | null;
  readonly autoModelAvailable: boolean;
}

/**
 * Which pickers accept a change. An offline or archived thread accepts none;
 * its pickers show the last known values.
 */
export function sessionDisabled(input: DisabledInput): SessionDisabled {
  const blocked = !input.online || !input.thread || input.thread.state === "archived";
  const settings = input.thread?.settings ?? null;
  const selectingAuto = settings?.model === AUTO_MODEL;
  const canAuto = (input.catalog?.auto_model_enabled ?? true) && input.autoModelAvailable;
  const context = blocked || !settings;
  return {
    model: blocked || !(canAuto || canManualModel(input.live)),
    effort: blocked || selectingAuto || !canChangeThinking(input.live),
    approval: blocked,
    context,
    prewalk: context || selectingAuto || input.thread?.presentation?.auto_model != null,
  };
}

export interface SessionViewInput {
  readonly settings: ThreadSettings | null;
  readonly catalog: ModelCatalog | null;
  readonly approvalDefault: ApprovalDefault;
  readonly policy: ContextPolicy | null;
  readonly live: LiveState | null;
  readonly thread: ThreadSummary | null;
  readonly autoModelAvailable: boolean;
  readonly pending: ReadonlySet<SessionChangeKind>;
  readonly sort: ModelSort;
}

export interface PrewalkTargetOption {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly group: "inherit" | "saved" | "roles" | "models";
}

export interface SessionView {
  readonly model: {
    readonly selectingAuto: boolean;
    readonly autoEnabled: boolean;
    readonly canAuto: boolean;
    readonly canManual: boolean;
    readonly display: string;
    /** Saved model or role (`@name`), for the selected row in Roles and search. */
    readonly savedModel: string | null;
    readonly showingSavedRole: boolean;
    readonly currentModelId: string | null;
    readonly providers: readonly string[];
  };
  readonly effort: {
    readonly current: string;
    readonly display: string;
    /** The glyph's level: Auto shows the live per-request level. */
    readonly icon: string;
    readonly options: readonly PickerOption[];
  };
  readonly approval: {
    readonly current: ConcreteApprovalMode | null;
    readonly display: string;
    readonly options: readonly PickerOption[];
  };
  readonly context: {
    readonly autoCompaction: boolean;
    readonly extendedContext: boolean;
    readonly modelLabel: string;
    readonly live: boolean;
    readonly pricing: ContextPricingView;
  };
  readonly prewalk: {
    readonly enabled: boolean;
    readonly disabledByAuto: boolean;
    /** `inherit` while the thread keeps the policy target. */
    readonly selectedTarget: string;
    readonly targets: readonly PrewalkTargetOption[];
  };
}

export function sessionView(input: SessionViewInput): SessionView {
  const { settings, catalog, live, thread, pending } = input;
  const models = catalog?.models ?? [];
  const session = live?.process === "live" ? (live.session ?? null) : null;
  const catalogReady = catalog?.fetched_ms != null;

  // Model
  const savedModel = settings?.model ?? null;
  const savedRoleDefinition =
    MODEL_ROLES.find((role) => `@${role.name}` === (savedModel ?? "@default")) ?? null;
  const savedRole = savedRoleDefinition
    ? (catalog?.roles.find((role) => role.name === savedRoleDefinition.name) ?? null)
    : null;
  const selectingAuto = savedModel === AUTO_MODEL;
  const autoPrewalkDisabled = selectingAuto || thread?.presentation?.auto_model != null;
  const autoEnabled = catalog?.auto_model_enabled ?? true;
  const canAuto = autoEnabled && input.autoModelAvailable;
  const canManual = canManualModel(live);
  // Native fallback remains authoritative outside temporary Prewalk planning.
  const liveModel = session?.model ?? null;
  const implementation = prewalkImplementationId(live);
  const modelPending = pending.has("model");
  const configuredModelId = selectingAuto
    ? null
    : savedModel?.startsWith("@")
      ? (savedRole?.model ?? null)
      : (savedModel ?? implementation ?? chatModel(catalog, null)?.id ?? null);
  const currentModelId =
    modelPending || implementation ? configuredModelId : (liveModel?.id ?? configuredModelId);
  const showingSavedRole =
    !!savedModel?.startsWith("@") &&
    !!savedRoleDefinition &&
    (modelPending || !!implementation || !liveModel || liveModel.id === configuredModelId);
  const currentModel = models.find((model) => model.id === currentModelId) ?? null;
  const modelDisplay = selectingAuto
    ? autoEnabled
      ? "Auto Inference"
      : "Auto Inference · disabled"
    : showingSavedRole && savedRoleDefinition
      ? savedRoleDefinition.label
      : (currentModel?.name ?? liveModel?.name ?? currentModelId ?? "Select model");

  // Effort
  const configuredThinking = settings?.thinking ?? catalog?.default_effort ?? AUTO_EFFORT;
  const currentThinking = selectingAuto
    ? AUTO_EFFORT
    : catalog
      ? allowedChatEffort(currentModel, configuredThinking)
      : canonicalEffort(configuredThinking);
  const resolvedThinking = session?.thinking ?? null;
  const thinkingIcon = selectingAuto
    ? AUTO_EFFORT
    : currentThinking === AUTO_EFFORT
      ? implementation
        ? AUTO_EFFORT
        : (resolvedThinking ?? AUTO_EFFORT)
      : currentThinking;
  const effortOptions = chatEfforts(selectingAuto ? null : currentModel).map(
    (level): PickerOption => ({
      value: level,
      label: humanize(level),
      detail:
        level === AUTO_EFFORT
          ? selectingAuto
            ? "Chosen with the model once on first send"
            : "OMP picks per request"
          : "",
      providers: [],
      disabled: false,
    }),
  );

  // Certified OMP omits the runtime mode; use the profile read, not guessed project overlays.
  const reported = pending.has("approval")
    ? undefined
    : (session as (typeof session & { approvalMode?: unknown }) | null)?.approvalMode;
  const currentApproval = resolveApprovalMode(
    settings?.approval,
    input.approvalDefault.setting,
    reported,
  );

  // Context
  const contextModel =
    models.find((model) => model.id === (liveModel?.id ?? currentModelId)) ?? null;

  // Prewalk
  const defaults = catalog?.prewalk ?? { enabled: false, target: "@smol" };
  const enabledChoice = settings?.prewalk?.enabled ?? null;
  const targetChoice = settings?.prewalk?.target ?? null;
  const target = targetChoice ?? defaults.target;
  const roles = MODEL_ROLES.map((definition) => {
    const role = catalog?.roles.find((item) => item.name === definition.name);
    const model = models.find((item) => item.id === role?.model);
    return {
      value: `@${definition.name}`,
      label: `${definition.label} · @${definition.name}${model ? ` · ${model.name}` : ""}`,
      available: catalogReady && !!model,
    };
  });
  const targetModel = (value: string) => {
    const ids = pickerIds(value, models);
    return models.find((model) => ids.includes(model.id)) ?? null;
  };
  const targetAvailable = (value: string) =>
    value.startsWith("@")
      ? roles.some((role) => role.value === value && role.available)
      : targetModel(value) !== null;
  const targetLabel = (value: string) =>
    value.startsWith("@")
      ? (roles.find((role) => role.value === value)?.label ?? value)
      : (targetModel(value)?.name ?? value);
  const targetListed =
    targetChoice !== null &&
    (targetChoice.startsWith("@")
      ? roles.some((role) => role.value === targetChoice)
      : models.some((model) => model.id === targetChoice));
  const targets: PrewalkTargetOption[] = [
    {
      value: "inherit",
      label: `Inherit · ${targetLabel(defaults.target)}${targetAvailable(defaults.target) ? "" : " · unavailable"}`,
      disabled: false,
      group: "inherit",
    },
    ...(targetChoice !== null && !targetListed
      ? [
          {
            value: targetChoice,
            label: `${targetLabel(target)}${targetAvailable(target) ? " · saved selection" : " · unavailable"}`,
            disabled: true,
            group: "saved" as const,
          },
        ]
      : []),
    ...roles.map((role) => ({
      value: role.value,
      label: `${role.label}${role.available ? "" : " · unavailable"}`,
      disabled: !role.available,
      group: "roles" as const,
    })),
    ...sortModels(models, input.sort).map((model) => ({
      value: model.id,
      label: `${model.name} · ${model.id}`,
      disabled: false,
      group: "models" as const,
    })),
  ];

  return {
    model: {
      selectingAuto,
      autoEnabled,
      canAuto,
      canManual,
      display: modelDisplay,
      savedModel,
      showingSavedRole,
      currentModelId,
      providers: providersOf(currentModel?.provider),
    },
    effort: {
      current: currentThinking,
      display: selectingAuto ? "With model" : humanize(currentThinking),
      icon: thinkingIcon,
      options: effortOptions,
    },
    approval: {
      current: currentApproval,
      display: currentApproval
        ? APPROVAL_LABEL[currentApproval]
        : input.approvalDefault.loading
          ? "Loading…"
          : "Unavailable",
      options: APPROVAL_MODES.map((mode) => ({
        value: mode,
        label: APPROVAL_LABEL[mode],
        detail: APPROVAL_DESCRIPTION[mode],
        providers: [],
        disabled: false,
      })),
    },
    context: {
      autoCompaction: effectiveAutoCompaction(settings, input.policy),
      extendedContext: effectiveExtendedContext(settings, input.policy),
      modelLabel: contextModel?.name ?? liveModel?.name ?? currentModelId ?? "No model selected",
      live: liveModel !== null,
      pricing: contextPricing(contextModel),
    },
    prewalk: {
      enabled: !autoPrewalkDisabled && (enabledChoice ?? defaults.enabled),
      disabledByAuto: autoPrewalkDisabled,
      selectedTarget: targetChoice ?? "inherit",
      targets,
    },
  };
}

/** The model row shown as selected: the saved role in Roles and search, else the model. */
export function selectedModelValue(view: SessionView["model"], pane: ModelPane, query: string) {
  if (view.selectingAuto) return AUTO_MODEL;
  return view.showingSavedRole && (pane === "roles" || query.trim() !== "")
    ? view.savedModel
    : (view.currentModelId ?? "");
}
