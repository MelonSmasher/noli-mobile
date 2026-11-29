import type { AgentsListResult, SubagentInfo } from "@melonsmasher/noli-contracts";
import {
  agentStatus,
  agentTree,
  breadcrumbPath,
  isActive,
  siblingId,
} from "@melonsmasher/noli-presentation/timeline";

import type { ChildDelivery, ChildTarget } from "../composer";

/*
 * The Agents workspace's decisions (desktop `subagents.svelte.ts`,
 * `AgentHub.svelte`, `child-messages.ts` `childReadReason`), as plain
 * functions of what the server reported. Status, titles, lineage and totals
 * come from the presentation package; this file only decides what the roster
 * shows and which controls a child offers.
 */

/**
 * The roster as last observed: the newest `agents.list` (or the saved one),
 * then the live snapshot's controls, then its live rows, each newer source
 * replacing a row by id (desktop `connect` effect). The main session's own
 * row stays in: lineage and breadcrumbs need it, the views drop it.
 */
export function rosterAgents(
  base: readonly SubagentInfo[],
  controls: AgentsListResult | null | undefined,
  live: readonly SubagentInfo[] | undefined,
): SubagentInfo[] {
  const rows = new Map<string, SubagentInfo>();
  for (const agent of base) rows.set(agent.id, agent);
  for (const agent of controls?.agents ?? []) rows.set(agent.id, agent);
  for (const agent of live ?? []) rows.set(agent.id, agent);
  return [...rows.values()];
}

/** Everything but the root session's own row. */
export function childAgents(all: readonly SubagentInfo[]): SubagentInfo[] {
  return all.filter((agent) => agent.kind !== "main");
}

/** What the open conversation allows: reads always, controls only on a live, writable root. */
export interface AgentScope {
  /** The thread's machine is connected. */
  readonly online: boolean;
  /** The root process is live on a current stream (`LiveState.process === "live"`). */
  readonly rootLive: boolean;
  readonly archived: boolean;
  /**
   * The roster was observed under another conversation binding than the
   * thread's current one (the session was replaced, or this is a stale screen).
   */
  readonly superseded: boolean;
  /** Bridge capabilities from the newest roster; null before one is observed. */
  readonly capabilities: AgentsListResult["capabilities"] | null;
}

/** Why nothing can be changed from here, or null (desktop `childReadReason`). */
export function readOnlyReason(scope: AgentScope): string | null {
  if (scope.superseded)
    return "This roster belongs to an earlier session of the thread. It's read-only.";
  if (!scope.online) return "The machine is offline. Showing what was saved on this phone.";
  if (!scope.rootLive)
    return "The thread's session isn't running. Reading a child never starts it.";
  if (scope.archived) return "Archived threads are read-only.";
  return null;
}

/** Why `agent` takes no commands at all, or null (desktop `controlReason`). */
export function controlReason(agent: SubagentInfo, scope: AgentScope): string | null {
  const readOnly = readOnlyReason(scope);
  if (readOnly) return readOnly;
  if (agent.kind === "advisor") return "Advisors report to the session; they take no commands.";
  if (agent.kind === "main") return "This is the thread's own session, not a child.";
  if (agent.kind !== "sub") return "Only child agents can be controlled.";
  if (agent.state === "terminated") return "This child was stopped for good. It can't be revived.";
  if (agent.state === "unknown" || agent.state === undefined)
    return "This child's lifecycle is unknown, so it can't be controlled.";
  return null;
}

/** Why a bridge API is unavailable, or null when the roster reports it available. */
export function capabilityReason(
  capabilities: AgentsListResult["capabilities"] | null,
  name: string,
): string | null {
  const capability = capabilities?.[name];
  if (capability?.available) return null;
  return capability?.detail || "The machine hasn't reported this control yet.";
}

/** Stop shows only while the child is queued, working or waiting, and the bridge can kill it. */
export function canStop(agent: SubagentInfo, scope: AgentScope): boolean {
  return (
    isActive(agentStatus(agent, scope.rootLive)) &&
    controlReason(agent, scope) === null &&
    capabilityReason(scope.capabilities, agent.live ? "agents.kill.live" : "agents.kill.parked") ===
      null
  );
}

/** The composer's view of the open child (`ChildTarget`). */
export function childTarget(agent: SubagentInfo, scope: AgentScope): ChildTarget {
  const resting = agent.state === "parked" || agent.state === "idle";
  const unavailable: Record<ChildDelivery, string | null> = {
    steer: capabilityReason(scope.capabilities, "agents.steer"),
    follow_up: capabilityReason(scope.capabilities, "agents.followUp"),
    turn: capabilityReason(scope.capabilities, "agents.turn"),
  };
  return {
    agentId: agent.id,
    name: agent.agent || agent.id,
    model: agent.model ?? null,
    effort: agent.effort ?? null,
    running: isActive(agentStatus(agent, scope.rootLive)),
    parked: resting,
    blocked: controlReason(agent, scope),
    unavailable,
    definition: agent.definition ?? null,
  };
}

export type RosterFilter = "running" | "done" | "all";

/** Running while any child is active, otherwise All (desktop `AgentHub` `filter`). */
export function defaultFilter(agents: readonly SubagentInfo[], rootLive: boolean): RosterFilter {
  return agents.some((agent) => isActive(agentStatus(agent, rootLive))) ? "running" : "all";
}

export function filterCounts(
  agents: readonly SubagentInfo[],
  rootLive: boolean,
): Readonly<Record<RosterFilter, number>> {
  const running = agents.filter((agent) => isActive(agentStatus(agent, rootLive))).length;
  return { running, done: agents.length - running, all: agents.length };
}

export interface RosterRow {
  readonly agent: SubagentInfo;
  /** Lineage depth below the root session. */
  readonly depth: number;
}

/**
 * The rows the roster shows: every child under its parent at its real depth
 * (desktop "By parent" grouping, the one view mobile offers), keeping only
 * those that pass the filter and match the search over identity, task,
 * model, intent, tool, status and parent.
 */
export function rosterRows(
  all: readonly SubagentInfo[],
  options: { readonly filter: RosterFilter; readonly query: string; readonly rootLive: boolean },
): RosterRow[] {
  const needle = options.query.trim().toLowerCase();
  const children = childAgents(all);
  const keep = new Set(
    children
      .filter((agent) => {
        const status = agentStatus(agent, options.rootLive);
        if (options.filter === "running" && !isActive(status)) return false;
        if (options.filter === "done" && isActive(status)) return false;
        if (!needle) return true;
        const parent = all.find((row) => row.id === agent.parent_id);
        return [
          agent.agent,
          agent.id,
          agent.task,
          agent.description,
          agent.model,
          agent.last_intent,
          agent.current_tool,
          status,
          parent?.agent,
        ].some((value) => value?.toLowerCase().includes(needle));
      })
      .map((agent) => agent.id),
  );
  return agentTree(children).filter((row) => keep.has(row.agent.id));
}

/** Honest empty states (desktop `AgentHub` `empty`). */
export function emptyLabel(filter: RosterFilter, query: string): string {
  if (query.trim()) return "No matching agents";
  if (filter === "running") return "No running agents";
  if (filter === "done") return "No finished agents";
  return "No agents observed yet";
}

/** Where the open child sits: its ancestors and its siblings under the same parent. */
export interface ChildPlace {
  /** Ancestors below the root session, outermost first, then the child itself. */
  readonly path: readonly SubagentInfo[];
  /** The parent child, or null when the parent is the root session. */
  readonly parent: SubagentInfo | null;
  /** Previous and next sibling, wrapping; null without another sibling. */
  readonly previous: string | null;
  readonly next: string | null;
  /** 1-based position among its siblings, and how many there are. */
  readonly position: number;
  readonly siblings: number;
}

export function childPlace(all: readonly SubagentInfo[], id: string): ChildPlace {
  const path = breadcrumbPath(all, id);
  const self = all.find((agent) => agent.id === id);
  const parent = path.length > 1 ? path[path.length - 2]! : null;
  // Same parent resolution as the package's `siblingId`: a parent id that
  // isn't in the roster (or points at itself) counts as no parent.
  const ids = new Set(all.map((agent) => agent.id));
  const parentKey = (agent: SubagentInfo | undefined) =>
    agent?.parent_id && agent.parent_id !== agent.id && ids.has(agent.parent_id)
      ? agent.parent_id
      : null;
  const siblings = childAgents(all).filter((agent) => parentKey(agent) === parentKey(self));
  return {
    path,
    parent,
    previous: siblingId(all, id, -1),
    next: siblingId(all, id, 1),
    position: siblings.findIndex((agent) => agent.id === id) + 1,
    siblings: siblings.length,
  };
}
