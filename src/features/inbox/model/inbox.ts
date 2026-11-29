import type { Project, ThreadSummary } from "@melonsmasher/noli-contracts";
import { fuzzyScore } from "@melonsmasher/noli-presentation/composer";

import { overlayScope, type InboxOverlays } from "./overlays";
import { isSnoozed } from "./snooze";
import { matchesStatus, type StatusFilter } from "./status";
import type { ThreadOrder } from "./thread-order";

/** One paired machine's inbox as the data layer reports it (`ServerEntry` + `InboxState`). */
export interface MachineInbox {
  readonly machineId: string;
  /** The server answering for the machine (`ServerEntry.serverId`); overlays belong to it. */
  readonly serverId: string | null;
  readonly label: string;
  readonly online: boolean;
  /** While not online: whether the machine is trying to connect, and how. */
  readonly connecting: MachineConnecting | null;
  readonly source: "none" | "cache" | "live";
  readonly savedMs: number | null;
  readonly projects: readonly Project[];
  /** Last activity first; archived threads never present. */
  readonly threads: readonly ThreadSummary[];
  /** Threads with a local draft on this phone. */
  readonly draftThreadIds: ReadonlySet<string>;
}

export type Shelf = "active" | "snoozed" | "settled";

/** A machine that isn't online is on its first try, or retrying after losing it. */
export type MachineConnecting = "connecting" | "reconnecting";

/** `ServerEntry.connection`'s state as a row's indicator reads it. */
export function machineConnecting(state: string): MachineConnecting | null {
  return state === "connecting" || state === "reconnecting" ? state : null;
}

export interface InboxRow {
  /** Server instance id + thread id: colliding thread ids on two machines stay apart. */
  readonly key: string;
  readonly machineId: string;
  readonly serverId: string | null;
  readonly machineLabel: string;
  readonly thread: ThreadSummary;
  readonly project: Project | null;
  /** The project's name, "No project", or the bare id of a project this phone has no record of. */
  readonly projectName: string;
  readonly online: boolean;
  /** While not online: the machine is trying to connect (the row shows a spinner, not cloud-off). */
  readonly connecting: MachineConnecting | null;
  /** When the cached rows of an offline machine were saved; null while live. */
  readonly savedMs: number | null;
  readonly hasDraft: boolean;
  /** A lifecycle command for this row is still in flight. */
  readonly pending: boolean;
  readonly shelf: Shelf;
}

export function rowKey(machineId: string, threadId: string): string {
  return JSON.stringify([machineId, threadId]);
}

/** Repository identity across machines (desktop `project-identity.ts`); null without a remote. */
export function repositoryKey(project: Pick<Project, "repository">): string | null {
  const repository = project.repository;
  const stable = repository?.stable;
  if (repository?.origin && stable && repository.forge === stable.provider) {
    const id = stable.provider === "github" ? stable.repository_id : stable.project_id;
    return `native:${JSON.stringify([repository.origin, stable.provider, id])}`;
  }
  return repository?.key || null;
}

/** The project filter's key: one repository across machines, else one checkout. */
export function projectGroupKey(machineId: string, project: Project): string {
  const repository = repositoryKey(project);
  return repository ? `repository:${repository}` : `checkout:${rowKey(machineId, project.id)}`;
}

export const NO_PROJECT = "no-project";

export interface InboxFilters {
  readonly search: string;
  readonly machineId: string | null;
  /** A projectGroupKey, NO_PROJECT, or null for every project. */
  readonly project: string | null;
  readonly status: StatusFilter | null;
}

export const NO_FILTERS: InboxFilters = {
  search: "",
  machineId: null,
  project: null,
  status: null,
};

export interface ProjectFilterOption {
  readonly key: string;
  readonly name: string;
  /** Machines holding a checkout, for telling same-named projects apart. */
  readonly machines: readonly string[];
  /** The first checkout seen, whose icon the option shows. */
  readonly checkout: { readonly machineId: string; readonly project: Project };
  /** Which shelves have threads in it (README: Active/Snoozed/Settled indicators). */
  readonly shelves: ReadonlySet<Shelf>;
}

export interface InboxView {
  readonly active: readonly InboxRow[];
  readonly snoozed: readonly InboxRow[];
  readonly settled: readonly InboxRow[];
  /** Every row before search and filters. */
  readonly total: number;
  /** Every row before search and filters, by key (bulk re-checks against it). */
  readonly byKey: ReadonlyMap<string, InboxRow>;
  readonly machines: readonly { readonly machineId: string; readonly label: string }[];
  readonly projects: readonly ProjectFilterOption[];
  /** Any row in a project-less thread, for the "No project" filter. */
  readonly hasProjectless: boolean;
}

/**
 * Every paired machine's threads merged into one inbox (desktop
 * `Sidebar.svelte` + `store.inbox`): lifecycle overlays applied, then the
 * Snoozed, Active and Settled shelves. Search is fuzzy over title, project,
 * machine and branch from the cached summaries, so it works offline.
 *
 * `order` is stateful across calls: it is told about every row so a change
 * after the first sight moves the row up, as on desktop.
 */
export function buildInbox(
  machines: readonly MachineInbox[],
  overlays: InboxOverlays,
  order: ThreadOrder,
  filters: InboxFilters,
  now: number,
): InboxView {
  const rows: InboxRow[] = [];
  const seen = new Set<string>();
  for (const machine of machines) {
    const initial = order.beginMachine(machine.machineId, machine.source === "live");
    const projects = new Map(machine.projects.map((project) => [project.id, project]));
    const base = new Map(machine.threads.map((thread) => [thread.id, thread]));
    const ids = [...base.keys()];
    const scope = overlayScope(machine.machineId, machine.serverId);
    for (const id of overlays.confirmedIds(scope)) if (!base.has(id)) ids.push(id);
    for (const id of ids) {
      const thread = overlays.project(scope, id, base.get(id) ?? null);
      if (!thread) continue;
      const key = rowKey(machine.machineId, id);
      seen.add(key);
      order.observe({ key, thread }, initial);
      const project = thread.project_id == null ? null : (projects.get(thread.project_id) ?? null);
      rows.push({
        key,
        machineId: machine.machineId,
        serverId: machine.serverId,
        machineLabel: machine.label,
        thread,
        project,
        projectName:
          thread.project_id == null ? "No project" : (project?.name ?? thread.project_id),
        online: machine.online,
        connecting: machine.online ? null : machine.connecting,
        savedMs: machine.online ? null : machine.savedMs,
        hasDraft: machine.draftThreadIds.has(id),
        pending: overlays.isPending(scope, id),
        shelf: shelfOf(thread, now),
      });
    }
  }
  for (const key of [...order.keys()]) if (!seen.has(key)) order.remove(key);

  const projectOptions = new Map<
    string,
    {
      name: string;
      machines: Set<string>;
      shelves: Set<Shelf>;
      checkout: { machineId: string; project: Project };
    }
  >();
  let hasProjectless = false;
  for (const row of rows) {
    if (filters.machineId && row.machineId !== filters.machineId) continue;
    if (!row.project) {
      hasProjectless ||= row.thread.project_id == null;
      continue;
    }
    const groupKey = projectGroupKey(row.machineId, row.project);
    let option = projectOptions.get(groupKey);
    if (!option) {
      option = {
        name: row.project.name,
        machines: new Set(),
        shelves: new Set(),
        checkout: { machineId: row.machineId, project: row.project },
      };
      projectOptions.set(groupKey, option);
    }
    option.machines.add(row.machineLabel);
    option.shelves.add(row.shelf);
  }

  const visible = rows.filter((row) => matchesFilters(row, filters));
  return {
    snoozed: visible
      .filter((row) => row.shelf === "snoozed")
      .sort(
        (a, b) =>
          (a.thread.snoozed_until_ms ?? 0) - (b.thread.snoozed_until_ms ?? 0) ||
          compareKeys(a.key, b.key),
      ),
    active: order.sort(visible.filter((row) => row.shelf === "active")),
    settled: visible
      .filter((row) => row.shelf === "settled")
      .sort(
        (a, b) =>
          b.thread.last_activity_ms - a.thread.last_activity_ms || compareKeys(a.key, b.key),
      ),
    total: rows.length,
    byKey: new Map(rows.map((row) => [row.key, row])),
    machines: machines
      .filter((machine) => rows.some((row) => row.machineId === machine.machineId))
      .map(({ machineId, label }) => ({ machineId, label })),
    projects: [...projectOptions]
      .map(([key, option]) => ({
        key,
        name: option.name,
        machines: [...option.machines],
        shelves: option.shelves,
        checkout: option.checkout,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || compareKeys(a.key, b.key)),
    hasProjectless,
  };
}

/** Snoozed wins over settled: a snoozed thread stays in Snoozed while its agents run. */
export function shelfOf(thread: ThreadSummary, now: number): Shelf {
  if (isSnoozed(thread, now)) return "snoozed";
  return thread.settlement.settled ? "settled" : "active";
}

export function matchesFilters(row: InboxRow, filters: InboxFilters): boolean {
  if (filters.machineId && row.machineId !== filters.machineId) return false;
  if (filters.project === NO_PROJECT) {
    if (row.thread.project_id != null) return false;
  } else if (filters.project) {
    if (!row.project || projectGroupKey(row.machineId, row.project) !== filters.project) {
      return false;
    }
  }
  if (filters.status && !matchesStatus(row.thread, filters.status)) return false;
  const query = filters.search.trim();
  if (!query) return true;
  return (
    fuzzyScore(query, [
      row.thread.title,
      row.projectName,
      row.machineLabel,
      row.thread.workspace.branch ?? "",
    ]) !== null
  );
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
