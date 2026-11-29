import {
  CONNECTION_VOCABULARY,
  type ConnectionKind,
  type ConnectionStatus,
} from "../../../ui/ConnectionStatusPill";

/** One paired machine's state in the shared vocabulary. */
export interface MachineStatus {
  readonly label: string;
  readonly status: ConnectionStatus;
}

export interface HomeConnection {
  readonly status: ConnectionStatus;
  /** For the wordmark's accessibility label, e.g. "Workstation: Connection failed". */
  readonly detail: string;
}

/**
 * Severity for the one dot that stands for every machine: a state that needs
 * the user (changed key, revoked, update) outranks a failure, which outranks
 * a reconnect, which outranks offline; Connected only when all are. Kinds
 * this table doesn't name (keyChanged, later additions)
 * rank above everything, so a new terminal state is never hidden.
 */
const RANK: Partial<Record<ConnectionKind, number>> = {
  connected: 0,
  sleeping: 1,
  offline: 1,
  connecting: 2,
  reconnecting: 2,
  upgradingDatabase: 2,
  awaitingApproval: 3,
  needsSignIn: 3,
  connectionFailed: 4,
  notSupported: 5,
  updateRequired: 5,
  revoked: 6,
};
const UNRANKED = 7;

/** A machine's state from its data-layer connection (`ServerEntry.connection`). */
export function serverStatus(server: {
  readonly connection: { readonly state: string };
  readonly cachedAtMs: number | null;
}): ConnectionStatus {
  switch (server.connection.state) {
    case "connected":
      return { kind: "connected" };
    case "connecting":
      return { kind: "connecting" };
    case "reconnecting":
      return { kind: "reconnecting" };
    case "failed":
      return { kind: "connectionFailed" };
    default:
      return { kind: "offline", lastUpdatedAt: server.cachedAtMs };
  }
}

/** The worst state across machines, naming the machines in it; null with nothing paired. */
export function homeConnection(machines: readonly MachineStatus[]): HomeConnection | null {
  if (machines.length === 0) return null;
  const rank = (entry: MachineStatus) => RANK[entry.status.kind] ?? UNRANKED;
  const worst = Math.max(...machines.map(rank));
  const affected = machines.filter((entry) => rank(entry) === worst);
  const first = affected[0]!;
  if (first.status.kind === "connected") {
    return {
      status: first.status,
      detail: machines.length === 1 ? `${first.label}: Connected` : "All machines connected",
    };
  }
  const status: ConnectionStatus =
    first.status.kind === "offline"
      ? { kind: "offline", lastUpdatedAt: oldest(affected) }
      : first.status;
  return {
    status,
    detail: `${affected.map((entry) => entry.label).join(", ")}: ${CONNECTION_VOCABULARY[status.kind].label}`,
  };
}

function oldest(entries: readonly MachineStatus[]): number | null {
  const dates = entries.flatMap((entry) =>
    entry.status.kind === "offline" && entry.status.lastUpdatedAt !== null
      ? [entry.status.lastUpdatedAt]
      : [],
  );
  return dates.length ? Math.min(...dates) : null;
}
