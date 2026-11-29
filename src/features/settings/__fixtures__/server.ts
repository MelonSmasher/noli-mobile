import type {
  PreferenceEntry,
  PreferencesSnapshot,
  ServerInfo,
} from "@melonsmasher/noli-contracts";

/** Tests only: a ready machine's ServerInfo as noli-server reports it. */
export function serverInfo(overrides: Partial<ServerInfo> = {}): ServerInfo {
  return {
    agent_protocol_version: 1,
    agents: [{ id: "omp", name: "Oh My Pi", state: "available", detail: "", version: "14.2.0" }],
    arch: "aarch64",
    checked_ms: Date.parse("2026-10-19T11:58:00Z"),
    context_reference_api: 1,
    database: { head: 120, schema_version: 1 },
    forges: [],
    home: "/Users/sam",
    hostname: "studio.local",
    model_catalogs: {},
    omp_setup: {
      update: {
        can_update: true,
        checking: false,
        updating: false,
        current_version: "14.2.0",
        checked_ms: 1,
      },
      bridge_update: {
        can_update: true,
        checking: false,
        updating: false,
        current_version: "0.4.1",
        available_version: "0.4.2",
      },
    },
    os: "macos",
    // The facade double's server (src/data/testing/facade-double.ts).
    server_id: "srv-1",
    server_version: "0.1.0",
    started_ms: Date.parse("2026-10-19T09:00:00Z"),
    ui_api_version: 1,
    wire_version: 1,
    ...overrides,
  };
}

export function preferenceEntry(
  overrides: Partial<PreferenceEntry> & Pick<PreferenceEntry, "key" | "effective">,
): PreferenceEntry {
  return {
    candidates: [],
    conflict: false,
    default_value: overrides.effective,
    source: "default",
    ...overrides,
  };
}

export function preferences(entries: PreferenceEntry[], pending = false): PreferencesSnapshot {
  return {
    entries,
    pending,
    revision: "7",
    // Not shown on the phone; the server always sends it.
    sync: {} as PreferencesSnapshot["sync"],
  };
}

/** The preferences desktop's Settings shows for one machine, with one fleet conflict. */
export const SAMPLE_PREFERENCES = preferences([
  preferenceEntry({
    key: { field: "default_workspace" },
    effective: { field: "default_workspace", value: "worktree" },
    source: "this_machine",
  }),
  preferenceEntry({
    key: { field: "auto_settle_on_merge" },
    effective: { field: "auto_settle_on_merge", value: false },
    source: "conflict",
    conflict: true,
    candidates: [
      {
        author: "studio",
        sequence: 3,
        desired: { mode: "set", value: { field: "auto_settle_on_merge", value: true } },
      },
      { author: "laptop", sequence: 4, desired: { mode: "default" } },
    ],
  }),
  preferenceEntry({
    key: { field: "task_dismissal" },
    effective: { field: "task_dismissal", value: 300 },
    source: "fleet",
  }),
  preferenceEntry({
    key: { field: "refresh_interval_secs" },
    effective: { field: "refresh_interval_secs", value: 60 },
  }),
]);
