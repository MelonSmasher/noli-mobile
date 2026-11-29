import type { ServerInfo } from "@melonsmasher/noli-contracts";

import type { MachineConnection } from "../../../modules/noli-runtime";
import type { ConnectionStatus } from "../../ui/ConnectionStatusPill";
import type { PairedMachine } from "../onboarding/machines";
import { type Reachability, stageText } from "./connection-log";

/**
 * What Settings → Machines says about one paired machine,
 * on top of onboarding's connection vocabulary: Setup needed once a
 * connected machine reports an unprepared agent, the stage of a connection
 * attempt, the next retry, and when this phone last reached it.
 */
export interface MachineView {
  readonly status: ConnectionStatus;
  /** What the status means and what to do, when it needs saying. */
  readonly note: string | null;
  /** The attempt in progress: its stage, or why it is retrying and when. */
  readonly progress: string | null;
  /** "Not answering since …", "Last connected …", from this phone's log. */
  readonly seen: string | null;
}

/** Every machine row and offline state says this (desktop's app-owned server stops when the app quits). */
export const REACHABILITY_NOTE =
  "A machine is reachable only while its Noli app or noli-server is running and the machine is awake. This phone can't start or wake it.";

/**
 * Why a connected machine can't run agents yet, or null when it can. Mirrors
 * desktop's startup check: no `omp` agent, one that is missing or broken, or
 * a first-time runtime preparation that is running or failed.
 */
export function setupProblem(name: string, info: ServerInfo | null): string | null {
  if (!info) return null;
  const install = info.omp_setup.install;
  if (install?.error) return `Setting up the agent on ${name} failed: ${install.error}`;
  if (install)
    return `Noli is setting up the agent on ${name} (${install.step.replaceAll("_", " ")}).`;
  const omp = info.agents.find((agent) => agent.id === "omp");
  if (!omp || omp.state === "not_installed") return `Oh My Pi isn't installed on ${name}.`;
  if (omp.state === "error") return `Oh My Pi doesn't start on ${name}: ${omp.detail}`;
  return null;
}

const TIME = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hour12: false });
const DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A clock time today, else a date. */
export function at(ms: number, nowMs: number): string {
  return new Date(ms).toDateString() === new Date(nowMs).toDateString()
    ? TIME.format(ms)
    : DATE.format(ms);
}

/** "just now", "12 min ago", "3 h ago", "18 Oct". */
export function ago(ms: number, nowMs: number): string {
  const age = Math.max(0, nowMs - ms);
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < 24 * HOUR) return `${Math.floor(age / HOUR)} h ago`;
  return DATE.format(ms);
}

function progressOf(connection: MachineConnection | undefined): string | null {
  if (connection?.state === "connecting") {
    const stage = stageText(connection.stage);
    const attempt = connection.attempt > 1 ? ` (attempt ${connection.attempt})` : "";
    return `${stage.charAt(0).toUpperCase()}${stage.slice(1)}${attempt}.`;
  }
  if (connection?.state === "reconnecting") {
    const wait = Math.max(1, Math.round(connection.retryInMs / 1000));
    return `Trying again in ${wait} s (attempt ${connection.attempt}).`;
  }
  return null;
}

function seenOf(status: ConnectionStatus, seen: Reachability, nowMs: number): string | null {
  if (status.kind === "connected" || status.kind === "setupNeeded") return null;
  const parts: string[] = [];
  if (seen.unreachableSinceMs !== null)
    parts.push(`Not connected since ${at(seen.unreachableSinceMs, nowMs)}`);
  if (seen.lastConnectedMs !== null)
    parts.push(`last connected ${ago(seen.lastConnectedMs, nowMs)}`);
  if (parts.length === 0) return "This phone hasn't reached it yet.";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export function machineView(
  machine: PairedMachine,
  connection: MachineConnection | undefined,
  info: ServerInfo | null,
  seen: Reachability,
  nowMs: number,
): MachineView {
  const setup = machine.status.kind === "connected" ? setupProblem(machine.name, info) : null;
  const status: ConnectionStatus = setup ? { kind: "setupNeeded" } : machine.status;
  return {
    status,
    note: setup
      ? `${setup} Finish setup in the Noli desktop app on ${machine.name}.`
      : machine.note,
    progress: machine.status.kind === "keyChanged" ? null : progressOf(connection),
    seen: seenOf(status, seen, nowMs),
  };
}
