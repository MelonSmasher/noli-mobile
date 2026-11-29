import type {
  PreferenceDesired,
  PreferenceEntry,
  PreferencesSnapshot,
  PreferenceValue,
} from "@melonsmasher/noli-contracts";
import { TASK_DISMISS_DELAYS } from "@melonsmasher/noli-presentation/timeline";

/**
 * The server preferences Settings → Machines shows read-only: only those
 * that change what this phone sees or does. Desktop changes
 * them (Fleet or This machine); the phone never sends `preferences.apply`.
 */
export const SHOWN_PREFERENCES = {
  default_workspace: "New threads start in",
  auto_settle_on_merge: "Settle merged pull/merge requests",
  auto_settle_on_close: "Settle closed pull/merge requests",
  auto_settle_after_days: "Settle inactive threads after",
  task_dismissal: "Dismiss finished task lists after",
} as const;

type ShownField = keyof typeof SHOWN_PREFERENCES;

const WORKSPACE: Readonly<Record<string, string>> = {
  worktree: "A new worktree",
  checkout: "The current checkout",
  temporary: "A temporary folder",
};

/** A preference value as desktop's settings describe it. */
export function describeValue(value: PreferenceValue): string {
  switch (value.field) {
    case "default_workspace":
      return WORKSPACE[value.value] ?? value.value;
    case "auto_settle_on_merge":
    case "auto_settle_on_close":
      return value.value ? "On" : "Off";
    case "auto_settle_after_days":
      return value.value === null ? "Never" : `${value.value} days`;
    case "task_dismissal":
      return (
        TASK_DISMISS_DELAYS.find((option) => option.seconds === value.value)?.label ??
        `${value.value} seconds`
      );
    default:
      return JSON.stringify(value.value);
  }
}

function describeDesired(desired: PreferenceDesired, fallback: PreferenceValue): string {
  return describeValue(desired.mode === "set" ? desired.value : fallback);
}

export interface ShownPreference {
  readonly field: ShownField;
  readonly label: string;
  readonly value: string;
  /** Where the value comes from, and the conflict when there is one. */
  readonly source: string;
  readonly conflict: boolean;
}

/** Desktop's wording for where an effective value comes from. */
const SOURCE: Readonly<Record<PreferenceEntry["source"], string>> = {
  this_machine: "Set for this machine",
  fleet: "Set for all machines",
  default: "Default",
  conflict: "Conflict",
};

function sourceText(entry: PreferenceEntry): string {
  if (!entry.conflict) return SOURCE[entry.source];
  const candidates = entry.candidates
    .map(
      (candidate) =>
        `${describeDesired(candidate.desired, entry.default_value)} from ${candidate.author}`,
    )
    .join(", ");
  const using = entry.local
    ? "This machine keeps its own value"
    : "Using the default until it's resolved";
  return `Machines disagree (${candidates}). ${using}.`;
}

/** The shown preferences, in SHOWN_PREFERENCES order; ones this server doesn't report are left out. */
export function shownPreferences(snapshot: PreferencesSnapshot): readonly ShownPreference[] {
  const byField = new Map(snapshot.entries.map((entry) => [entry.key.field, entry]));
  return (Object.keys(SHOWN_PREFERENCES) as ShownField[]).flatMap((field) => {
    const entry = byField.get(field);
    if (!entry) return [];
    return [
      {
        field,
        label: SHOWN_PREFERENCES[field],
        value: describeValue(entry.effective),
        source: sourceText(entry),
        conflict: entry.conflict,
      },
    ];
  });
}
