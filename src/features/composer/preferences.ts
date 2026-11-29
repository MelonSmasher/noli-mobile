import { useSyncExternalStore } from "react";

import { DEFAULT_FOLLOW_UP, type FollowUpBehavior } from "./delivery";
import { nativePreferencesFile } from "./native-io";

/*
 * The composer's device preferences (desktop `composer-preferences` and the
 * model picker's sort): per device, never synced to servers. Kept in one
 * small JSON file in the app's document directory, read once at first use.
 */

export type ModelSort = "custom" | "provider" | "name" | "context";
export const MODEL_SORTS: readonly ModelSort[] = ["custom", "provider", "name", "context"];

export interface ComposerPreferences {
  /** What Send does while a turn runs (default: steer). */
  readonly followUpBehavior: FollowUpBehavior;
  readonly modelSort: ModelSort;
}

export const DEFAULT_PREFERENCES: ComposerPreferences = {
  followUpBehavior: DEFAULT_FOLLOW_UP,
  modelSort: "custom",
};

/** One small text file; `null` when it does not exist. */
export interface PreferencesFile {
  read(): string | null;
  write(text: string): void;
}

/** Unknown or damaged values fall back field by field. */
export function parsePreferences(text: string | null): ComposerPreferences {
  if (!text) return DEFAULT_PREFERENCES;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_PREFERENCES;
  }
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    followUpBehavior:
      record.followUpBehavior === "steer" || record.followUpBehavior === "queue"
        ? record.followUpBehavior
        : DEFAULT_PREFERENCES.followUpBehavior,
    modelSort: MODEL_SORTS.includes(record.modelSort as ModelSort)
      ? (record.modelSort as ModelSort)
      : DEFAULT_PREFERENCES.modelSort,
  };
}

export class PreferencesStore {
  private value: ComposerPreferences | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly file: PreferencesFile) {}

  get(): ComposerPreferences {
    if (this.value === null) {
      try {
        this.value = parsePreferences(this.file.read());
      } catch {
        this.value = DEFAULT_PREFERENCES;
      }
    }
    return this.value;
  }

  set(patch: Partial<ComposerPreferences>): void {
    this.value = { ...this.get(), ...patch };
    try {
      this.file.write(JSON.stringify(this.value));
    } catch {
      // Kept for this session; the next launch uses the last saved value.
    }
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export const composerPreferences = new PreferencesStore(nativePreferencesFile);

export function useComposerPreferences(
  store: PreferencesStore = composerPreferences,
): ComposerPreferences {
  return useSyncExternalStore(store.subscribe, () => store.get());
}
