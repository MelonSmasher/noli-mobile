/** Test fixtures only: contract-shaped rows for the inbox model and render tests. */
import type { Project, ThreadSummary } from "@melonsmasher/noli-contracts";

import type { MachineInbox } from "../model/inbox";

export const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);

export function thread(id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id,
    title: `Thread ${id}`,
    activity: "idle",
    changes: [],
    created_ms: NOW - 86_400_000,
    last_activity_ms: NOW - 60_000,
    needs_attention: false,
    project_id: "p-noli",
    revision: 10,
    settings: { approval: "agent_default" },
    settlement: { auto_settle_disabled: false, kept_active: false, settled: false },
    state: "active",
    unread: false,
    workspace: { kind: "worktree", path: `/work/${id}`, branch: `noli/${id}` },
    ...overrides,
  };
}

export function project(id: string, name: string, overrides: Partial<Project> = {}): Project {
  return { id, name, is_git: true, path: `/src/${name}`, revision: 1, ...overrides };
}

/** The server every fixture machine answers as, unless overridden. */
export const SERVER = "srv-1";

export function machine(
  machineId: string,
  threads: readonly ThreadSummary[],
  overrides: Partial<MachineInbox> = {},
): MachineInbox {
  return {
    machineId,
    serverId: SERVER,
    label: machineId,
    online: true,
    connecting: null,
    source: "live",
    savedMs: null,
    projects: [project("p-noli", "noli")],
    threads,
    draftThreadIds: new Set(),
    ...overrides,
  };
}
