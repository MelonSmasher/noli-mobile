import type { ModelCatalog, ThreadSettings } from "@melonsmasher/noli-contracts";

import {
  applySessionChange,
  chatSettingsForCatalog,
  type ChatChoices,
  type SessionChange,
} from "./settings";

/*
 * The session settings of a thread that doesn't exist yet (desktop
 * `pendingChat`, store.svelte.ts `beginChat` / `#refreshChatDefaults` /
 * `setModel` / `setThinking`): the machine's profile and catalog defaults
 * until the user picks, and only the picked fields survive a later catalog
 * or profile. They travel with `threads.create`.
 */

export interface DraftSettings {
  readonly settings: ThreadSettings;
  /** Which of model and effort the user picked (the rest follow the machine). */
  readonly choices: ChatChoices;
  /** The catalog wasn't loaded when the defaults were last applied. */
  readonly awaitingCatalog: boolean;
}

const awaiting = (catalog: ModelCatalog | null) =>
  !catalog || (!catalog.fetched_ms && catalog.models.length === 0);

/** The catalog of `profile` (`default` when the machine names none). */
export function profileCatalog(
  catalogs: Readonly<Record<string, ModelCatalog | undefined>> | null | undefined,
  profile: string | null | undefined,
): ModelCatalog | null {
  return catalogs?.[profile ?? "default"] ?? null;
}

/** Desktop `beginChat`: inherited approval, the profile, the catalog's model and effort. */
export function initialDraftSettings(
  profile: string | null,
  catalog: ModelCatalog | null,
): DraftSettings {
  return {
    settings: chatSettingsForCatalog(
      {
        approval: "agent_default",
        model: null,
        thinking: "auto",
        profile,
        auto_compaction: null,
        extended_context: null,
      },
      catalog,
      { model: false, thinking: false },
      true,
    ),
    choices: { model: false, thinking: false },
    awaitingCatalog: awaiting(catalog),
  };
}

/**
 * The machine's defaults changed (its settings named another profile, or the
 * catalog arrived or refreshed): untouched model and effort follow them,
 * explicit valid choices stay (desktop `#refreshChatDefaults`, `setChatMachine`).
 */
export function refreshDraftSettings(
  current: DraftSettings,
  profile: string | null,
  catalog: ModelCatalog | null,
): DraftSettings {
  const profileChanged = (current.settings.profile ?? null) !== profile;
  const next = chatSettingsForCatalog(
    { ...current.settings, profile },
    catalog,
    current.choices,
    profileChanged ||
      current.awaitingCatalog ||
      (!current.choices.model && !current.settings.model),
  );
  const settings: ThreadSettings = {
    ...current.settings,
    profile,
    model: next.model,
    thinking: next.thinking,
    prewalk: next.prewalk,
  };
  const same =
    !profileChanged &&
    settings.model === current.settings.model &&
    settings.thinking === current.settings.thinking &&
    settings.prewalk === current.settings.prewalk &&
    current.awaitingCatalog === awaiting(catalog);
  return same ? current : { ...current, settings, awaitingCatalog: awaiting(catalog) };
}

/** A pick in the draft's session controls; nothing is sent until the thread is created. */
export function changeDraftSettings(
  current: DraftSettings,
  change: SessionChange,
  catalog: ModelCatalog | null,
): DraftSettings {
  const settings = applySessionChange(current.settings, change, catalog);
  const choices =
    change.kind === "model"
      ? // A deliberate model switch also commits its retained or normalized effort.
        { model: true, thinking: current.choices.thinking || catalog !== null }
      : change.kind === "thinking"
        ? { ...current.choices, thinking: true }
        : current.choices;
  return { ...current, settings, choices };
}
