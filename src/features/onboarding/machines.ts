import type { MeshPeer } from "@melonsmasher/noli-contracts";

import type {
  MachineConnection,
  MachinesSnapshot,
  NodeStatus,
} from "../../../modules/noli-runtime";
import type { ConnectionStatus } from "../../ui/ConnectionStatusPill";

/** A machine this phone holds a pin for, with what its connection says. */
export interface PairedMachine {
  /** SPKI SHA-256 of the server's key: its identity, never its name. */
  readonly instanceId: string;
  readonly name: string;
  readonly status: ConnectionStatus;
  /** What the status means and what to do, when it needs saying. */
  readonly note: string | null;
}

/** A Noli server discovery found that this phone isn't paired with. */
export interface DiscoveredMachine {
  readonly instanceId: string;
  readonly peerId: string;
  readonly name: string;
  /** A paired machine with this name or tailnet node now answers with this new key. */
  readonly replaces: string | null;
}

export interface MachineList {
  readonly paired: readonly PairedMachine[];
  readonly discovered: readonly DiscoveredMachine[];
}

/** Transient codes that mean the machine itself isn't answering (Mesh Core, noli-client). */
const UNREACHABLE: Readonly<Record<string, true>> = {
  server_unreachable: true,
  connect: true,
  timeout: true,
  server_shutting_down: true,
  server_unavailable: true,
};
/** The server no longer accepts this phone's grant. */
const REVOKED: Readonly<Record<string, true>> = {
  session_revoked: true,
  // The server itself refused this phone (Mesh Core's mesh-level denial).
  "mesh.denied": true,
  credential_ended: true,
  unauthenticated: true,
};

/** The machine refused this phone's grant: the pairing is no longer current. */
export function isRevoked(
  connection: { readonly state: string; readonly code?: string } | undefined,
): boolean {
  return (
    connection?.state === "failed" &&
    connection.code !== undefined &&
    REVOKED[connection.code] === true
  );
}

/**
 * The status vocabulary for one paired machine. Only the facade's welcome
 * makes it Connected; failures that retrying can't fix (revoked, changed key,
 * incompatible version) are terminal states, never "Reconnecting".
 */
export function machineStatus(
  name: string,
  connection: MachineConnection | undefined,
  nodeOnline: boolean,
  keyChanged: boolean,
): Pick<PairedMachine, "status" | "note"> {
  if (keyChanged) {
    return {
      status: { kind: "keyChanged" },
      note: `A machine named ${name} now answers with a different key than the one this phone paired with. If Noli was reset or reinstalled there, forget it here and pair again; otherwise don't trust it.`,
    };
  }
  if (!nodeOnline) {
    return {
      status: { kind: "offline", lastUpdatedAt: null },
      note: "Noli Mesh isn't connected on this phone.",
    };
  }
  if (connection === undefined) return { status: { kind: "connecting" }, note: null };
  // The node stopped under the attempt (it is resumed and woken on the
  // foreground, and the client then retries): Offline, not a failure.
  if (connection.state === "failed" && connection.code === "mesh.offline") {
    return {
      status: { kind: "offline", lastUpdatedAt: null },
      note: "Noli Mesh isn't connected on this phone.",
    };
  }
  switch (connection.state) {
    case "connected":
      return { status: { kind: "connected" }, note: null };
    case "connecting":
      return {
        status: { kind: connection.attempt > 1 ? "reconnecting" : "connecting" },
        note: null,
      };
    case "reconnecting":
      // Mesh Core reports a server that refused this phone at CONNECT (a
      // revoke there) the same way as one that isn't answering, so neither
      // "Sleeping" nor "Revoked" would be honest; say both, with both remedies.
      if (connection.code === "mesh.unavailable") {
        return {
          status: { kind: "reconnecting" },
          note: `Not answering: ${name} may be off or asleep, its Noli app or noli-server may not be running, or it may have revoked this phone. Start Noli there; if this phone was revoked, forget ${name} here and pair again.`,
        };
      }
      if (UNREACHABLE[connection.code]) {
        return {
          status: { kind: "sleeping" },
          note: `${name} can be reached only while its Noli app or noli-server is running. Start Noli there; this phone can't wake it.`,
        };
      }
      return { status: { kind: "reconnecting" }, note: connection.reason };
    case "failed":
      if (isRevoked(connection)) {
        return {
          status: { kind: "revoked" },
          note: `${name} no longer accepts this phone. Forget it here, then pair again if you still want to control it.`,
        };
      }
      if (connection.code === "server_update_required") {
        return {
          status: { kind: "updateRequired" },
          note: `Update Noli on ${name}. ${connection.reason}`,
        };
      }
      if (connection.code === "client_update_required" || connection.code === "wire_version") {
        return {
          status: { kind: "updateRequired" },
          note: `Update this app. ${connection.reason}`,
        };
      }
      return { status: { kind: "connectionFailed" }, note: connection.reason };
  }
}

/**
 * Another key answering, now, under a paired machine's tailnet node or name:
 * the pinned server's key changed. An offline peer proves nothing about the
 * key in use, so only an online one counts.
 */
function replacement(peers: readonly MeshPeer[], instanceId: string, peerId: string, name: string) {
  if (peers.some((peer) => peer.instance_id === instanceId && peer.online)) return undefined;
  return peers.find(
    (peer) =>
      peer.online &&
      peer.instance_id !== "" &&
      peer.instance_id !== instanceId &&
      (peer.peer_id === peerId || peer.name === name),
  );
}

/**
 * Paired machines (by name), then discovered unpaired servers. Machines are
 * keyed by instance id; a name only ever labels one.
 */
export function machineList(status: NodeStatus, machines: MachinesSnapshot | null): MachineList {
  const nodeOnline = status.state === "online";
  const connections = new Map(machines?.machines.map((m) => [m.id, m.connection]) ?? []);
  const pinned = new Set(status.servers.map((server) => server.instance_id));
  const replaced = new Map<string, string>();
  const paired = [...status.servers]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((server): PairedMachine => {
      const successor = replacement(status.peers, server.instance_id, server.peer_id, server.name);
      if (successor) replaced.set(successor.instance_id, server.name);
      return {
        instanceId: server.instance_id,
        name: server.name,
        ...machineStatus(
          server.name,
          connections.get(server.instance_id),
          nodeOnline,
          successor !== undefined,
        ),
      };
    });
  const discovered = status.peers
    .filter(
      (peer) =>
        peer.online && !peer.paired && peer.instance_id !== "" && !pinned.has(peer.instance_id),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((peer): DiscoveredMachine => ({
      instanceId: peer.instance_id,
      peerId: peer.peer_id,
      name: peer.name,
      replaces: replaced.get(peer.instance_id) ?? null,
    }));
  return { paired, discovered };
}
