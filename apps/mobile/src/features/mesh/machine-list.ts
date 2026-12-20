import type { ConnectionCatalogEntry } from "@noli/client-runtime/connection";
import type { EnvironmentId } from "@noli/contracts";
import { msg } from "gt-react-native";

import type { NodeStatus } from "../../../modules/noli-mesh";
import type { PendingMachine } from "../../connection/mesh/follower";
import type { RetiredBinding, StoredMachine } from "../../connection/mesh/machines-document";
import { m, type MessageResolver } from "../../i18n/messages";

const MESH = "mesh:";
const RETIRED = "mesh-retired:";

export type MachineState =
  /**
   * Stored with its environment: it connects, or shows why not. The registry may not have
   * installed it yet, which the follower's next apply tries again.
   */
  | {
      readonly kind: "registered";
      readonly environmentId: EnvironmentId;
      readonly enabled: boolean;
    }
  /** It refused this phone before its environment was known. */
  | { readonly kind: "denied" }
  /** It runs a Noli older than 0.2, which this phone cannot reach. */
  | { readonly kind: "older" }
  /**
   * An older record of it holds the environment it names. `holderOnline`: that record's machine is
   * on the tailnet now, so it is another machine, not this one reset.
   */
  | {
      readonly kind: "waiting";
      readonly holder: NonNullable<PendingMachine["holder"]> | null;
      readonly holderOnline: boolean;
    }
  /** Paired, and its environment not read yet. */
  | { readonly kind: "settingUp" };

export interface MeshMachineRow {
  readonly instanceId: string;
  readonly name: string;
  readonly presence: "online" | "offline" | "unknown";
  /** Whether Mesh Core pairs it now; null before the node reported. */
  readonly paired: boolean | null;
  readonly state: MachineState;
  /** A machine waiting for this one's environment, which could take its data over. */
  readonly claimant?: string;
  /** This phone's identity was reset: an unpaired machine is to be paired again, not forgotten. */
  readonly afterReset?: true;
}

/** A machine's earlier environment, kept with its data until the user lets it go. */
export interface RetiredRow {
  readonly instanceId: string;
  readonly environmentId: EnvironmentId;
  readonly machineName: string;
  /** Its removal began and has not finished: tapping it tries again. */
  readonly deleting?: true;
}

export interface MeshMachines {
  readonly machines: readonly MeshMachineRow[];
  readonly retired: readonly RetiredRow[];
}

const connectionIdOf = (entry: ConnectionCatalogEntry) =>
  entry.target._tag === "BearerConnectionTarget" ? entry.target.connectionId : null;

/**
 * A registered row's own registration in the catalog, or nothing: the entry its environment holds
 * may still be a retired binding or the machine it took over from, whose status is not its own.
 */
export function ownEntry(
  entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
  row: MeshMachineRow,
): ConnectionCatalogEntry | undefined {
  if (row.state.kind !== "registered") return undefined;
  const entry = entries.get(row.state.environmentId);
  return entry !== undefined && connectionIdOf(entry) === `${MESH}${row.instanceId}`
    ? entry
    : undefined;
}

/** The machine of a `mesh-retired:<instance>:<environment>` connection id. */
function retiredInstance(connectionId: string, environmentId: EnvironmentId): string | null {
  if (!connectionId.startsWith(RETIRED)) return null;
  const rest = connectionId.slice(RETIRED.length);
  const suffix = `:${environmentId}`;
  return rest.endsWith(suffix) ? rest.slice(0, -suffix.length) : null;
}

/**
 * The Mesh binding a catalog connection names: a machine's own (`mesh:<instance>`) or a machine's
 * earlier environment (`mesh-retired:<instance>:<environment>`); null for any other connection.
 */
export function meshBindingOf(
  entry: ConnectionCatalogEntry,
  environmentId: EnvironmentId,
): { readonly kind: "machine" | "retired"; readonly instanceId: string } | null {
  const connectionId = connectionIdOf(entry);
  if (connectionId === null) return null;
  const retired = retiredInstance(connectionId, environmentId);
  if (retired !== null) return { kind: "retired", instanceId: retired };
  return connectionId.startsWith(MESH)
    ? { kind: "machine", instanceId: connectionId.slice(MESH.length) }
    : null;
}

/**
 * Settings' machines: those Mesh Core pairs (from status), those registered (the follower's stored
 * machines), and the follower's pending ones, by instance id and then by name; and from the
 * catalog, the retired environments and the removals not finished.
 */
export function meshMachines(input: {
  readonly status: NodeStatus | null;
  readonly entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>;
  readonly stored: ReadonlyArray<StoredMachine>;
  readonly pending: ReadonlyMap<string, PendingMachine>;
  /** The follower's removals not finished yet. */
  readonly forgetting?: ReadonlyArray<
    Pick<RetiredBinding, "instanceId" | "environmentId" | "label">
  >;
}): MeshMachines {
  const forgetting = new Set(input.forgetting?.map((binding) => binding.environmentId));
  // A stored machine is a deletion only by its own binding: another's for its environment is not it.
  const removing = (instanceId: string, environmentId: EnvironmentId) =>
    input.forgetting?.some(
      (binding) => binding.instanceId === instanceId && binding.environmentId === environmentId,
    ) === true;
  const servers = new Map(input.status?.servers.map((server) => [server.instance_id, server]));
  const presenceOf = (instanceId: string): MeshMachineRow["presence"] => {
    const peer = input.status?.peers.find((candidate) => candidate.instance_id === instanceId);
    return peer === undefined ? "unknown" : peer.online ? "online" : "offline";
  };
  const pairedOf = (instanceId: string) => (input.status === null ? null : servers.has(instanceId));

  const rows = new Map<string, MeshMachineRow>();
  const retired: RetiredRow[] = [];
  const deleting = new Set<string>();
  const held = new Set(input.stored.map((machine) => machine.environmentId));
  for (const [environmentId, entry] of input.entries) {
    const connectionId = connectionIdOf(entry);
    if (connectionId === null) continue;
    const old = retiredInstance(connectionId, environmentId);
    if (old === null) continue;
    // A stored machine holds this environment, so the follower has no retired binding here: the
    // catalog's retired entry is stale, and the stored machine's own row speaks for it. One the
    // follower is still removing is listed from its own binding below, never from the catalog's.
    if (held.has(environmentId) || forgetting.has(environmentId)) continue;
    retired.push({
      instanceId: old,
      environmentId,
      machineName: servers.get(old)?.name ?? entry.target.label,
    });
  }
  for (const machine of input.stored) {
    const { instanceId, environmentId } = machine;
    // Its Forget has not finished: listed once as that deletion, installed in the registry or not.
    if (machine.forgetting === true || removing(instanceId, environmentId)) {
      deleting.add(instanceId);
      if (retired.some((row) => row.environmentId === environmentId)) continue;
      retired.push({
        instanceId,
        environmentId,
        machineName: servers.get(instanceId)?.name ?? machine.label,
        deleting: true,
      });
      continue;
    }
    const claimant = [...input.pending.values()].find(
      (candidate) => candidate.holder?.instanceId === instanceId,
    );
    rows.set(instanceId, {
      instanceId,
      name: servers.get(instanceId)?.name ?? machine.label,
      presence: presenceOf(instanceId),
      paired: pairedOf(instanceId),
      state: { kind: "registered", environmentId, enabled: machine.enabled },
      ...(claimant === undefined ? {} : { claimant: claimant.name }),
      ...(input.status?.state_reset === undefined ? {} : { afterReset: true as const }),
    });
  }
  // A removal the follower has not finished, named by its own binding (a catalog entry may be
  // stale): listed so it can be tried again, the registry holding it or not.
  for (const binding of input.forgetting ?? []) {
    if (retired.some((row) => row.environmentId === binding.environmentId)) continue;
    deleting.add(binding.instanceId);
    retired.push({
      instanceId: binding.instanceId,
      environmentId: binding.environmentId,
      machineName: servers.get(binding.instanceId)?.name ?? binding.label,
      deleting: true,
    });
  }
  const unregistered = new Map<string, string>([
    ...[...input.pending.values()].map((machine) => [machine.instanceId, machine.name] as const),
    ...[...servers.values()].map((server) => [server.instance_id, server.name] as const),
  ]);
  for (const [instanceId, name] of unregistered) {
    // One being deleted, which Mesh Core may still pair, is listed only as that deletion; one the
    // follower has heard from since (paired again, waiting for that deletion) is listed too.
    if (rows.has(instanceId) || (deleting.has(instanceId) && !input.pending.has(instanceId))) {
      continue;
    }
    const pending = input.pending.get(instanceId);
    rows.set(instanceId, {
      instanceId,
      name,
      presence: presenceOf(instanceId),
      paired: pairedOf(instanceId),
      state:
        pending === undefined
          ? { kind: "settingUp" }
          : pending.reason === "denied"
            ? { kind: "denied" }
            : pending.reason === "older"
              ? { kind: "older" }
              : {
                  kind: "waiting",
                  holder: pending.holder ?? null,
                  holderOnline:
                    pending.holder !== undefined &&
                    presenceOf(pending.holder.instanceId) === "online",
                },
    });
  }
  const byName = (a: { readonly name: string }, b: { readonly name: string }) =>
    a.name.localeCompare(b.name);
  return {
    machines: distinct([...rows.values()]).sort(byName),
    retired: retired.sort((a, b) => a.machineName.localeCompare(b.machineName)),
  };
}

/**
 * Machines that share a name are told apart by the start of their instance id: a hand-over or a
 * Forget must say which one it acts on.
 */
function distinct(rows: readonly MeshMachineRow[]): MeshMachineRow[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  return rows.map((row) =>
    (counts.get(row.name) ?? 0) > 1
      ? { ...row, name: `${row.name} (${row.instanceId.slice(0, 8)})` }
      : row,
  );
}

/**
 * A waiting machine can take the older record's place unless that record's machine is online: a
 * machine reset or reinstalled keeps no old key, so its old pin never comes online again.
 */
export const canHandOver = (state: MachineState): boolean =>
  state.kind === "waiting" && state.holder !== null && !state.holderOnline;

/**
 * What a machine's row says under its name. `connection` is the registry's status line for a
 * registered machine (Connected, Offline, Update Noli on it), shown only while it is switched on;
 * null while the registry has not installed it.
 */
export function machineDescription(
  row: MeshMachineRow,
  connection: string | null,
  resolve: MessageResolver = m,
): string {
  const presence =
    row.presence === "online"
      ? resolve(msg({ context: "a machine seen on the tailnet now" })`Online`)
      : row.presence === "offline"
        ? resolve(msg({ context: "a machine not on the tailnet now" })`Offline`)
        : null;
  const join = (...parts: ReadonlyArray<string | null>) =>
    parts.filter((part): part is string => part !== null && part !== "").join(" · ");
  const state = row.state;
  switch (state.kind) {
    case "registered":
      if (row.paired === false) {
        // After a reset of this phone's identity, pairing it again keeps what Forget deletes.
        if (row.afterReset === true) {
          return resolve(
            msg(
              "Paired with this device's old identity. Pair it again to keep what this device holds for it.",
            ),
          );
        }
        // A machine waiting for its environment could keep what Forget would delete.
        return row.claimant === undefined
          ? resolve(
              msg(
                "No longer paired with this device. Forget it to delete what this device keeps of it.",
              ),
            )
          : resolve(
              msg`No longer paired with this device. ${{ machine: row.claimant }} can use what this device keeps of it, if it is the same machine.`,
            );
      }
      return join(
        presence,
        state.enabled
          ? (connection ?? resolve(msg("Setting up the connection.")))
          : resolve(msg({ context: "a machine switched off on this phone" })`Off`),
        // Paired still (a reinstalled machine's old pin stays), it can be handed over all the same.
        row.claimant === undefined
          ? null
          : resolve(
              msg`${{ machine: row.claimant }} reports the same environment and can use what this device keeps of it, if it is the same machine.`,
            ),
      );
    case "denied":
      return join(presence, resolve(msg("This machine no longer accepts this device.")));
    case "older":
      return join(
        presence,
        resolve(msg("This machine runs an older Noli. Update Noli on it to use it here.")),
      );
    case "waiting": {
      // No holder: the environment is being removed by a Forget, and it is let in once it has.
      if (state.holder === null) {
        return resolve(msg("Waiting while this device deletes what it kept for this environment."));
      }
      // Only the environment is known to match: whether it is the same machine is the user's call.
      const waiting = resolve(
        msg`Waiting: it reports the same environment as ${{ holder: state.holder.label }}, which this device keeps data for.`,
      );
      return state.holderOnline
        ? join(
            waiting,
            resolve(
              msg`${{ label: state.holder.label }} is online, so it is another machine. Forget the one that isn't yours.`,
            ),
          )
        : waiting;
    }
    case "settingUp":
      return join(presence, resolve(msg("Setting up the connection.")));
  }
}
