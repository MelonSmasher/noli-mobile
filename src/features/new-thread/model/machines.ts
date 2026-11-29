import type { ProviderStatus } from "@melonsmasher/noli-contracts";

import type { MachineConnection } from "../../../../modules/noli-runtime/src/client";
import { relativeTime } from "../../inbox/model/status";

/** A server's connection as the data layer reports it (`ServerEntry.connection`). */
export type ServerConnection = MachineConnection | { readonly state: "offline" };

export interface MachineFacts {
  readonly label: string;
  readonly connection: ServerConnection;
  readonly cachedAtMs: number | null;
}

/** Whether a new thread can start on a machine, and if not, why. */
export type MachineAvailability =
  | { readonly selectable: true; readonly detail: string | null }
  | {
      readonly selectable: false;
      readonly reason: string;
      /** The failure's own words (connection `reason`, OMP detail), when it has any. */
      readonly detail: string | null;
      /** A reconnect is worth offering (failed or backing off). */
      readonly retry: boolean;
    };

/** OMP missing from the machine's agent list means threads can't start there. */
export function ompMissing(agents: readonly ProviderStatus[] | null | undefined): boolean {
  return agents?.some((agent) => agent.id === "omp" && agent.state === "not_installed") ?? false;
}

/**
 * The machine step's row state: only connected machines with OMP are
 * selectable. Failure codes are shown verbatim, never softened into a retry.
 */
export function machineAvailability(
  machine: MachineFacts,
  agents: readonly ProviderStatus[] | null | undefined,
  now: number,
): MachineAvailability {
  const { connection } = machine;
  switch (connection.state) {
    case "connected":
      if (ompMissing(agents)) {
        const omp = agents?.find((agent) => agent.id === "omp");
        return {
          selectable: false,
          reason: "OMP isn't installed",
          detail: omp?.detail.trim() || "Install OMP on this machine to start threads here.",
          retry: false,
        };
      }
      return { selectable: true, detail: null };
    case "connecting":
      return { selectable: false, reason: "Connecting…", detail: null, retry: false };
    case "reconnecting":
      return {
        selectable: false,
        reason: `Reconnecting · ${connection.code}`,
        detail: connection.reason || null,
        retry: true,
      };
    case "failed":
      return {
        selectable: false,
        reason: `Failed · ${connection.code}`,
        detail: connection.reason || null,
        retry: true,
      };
    case "offline":
      return {
        selectable: false,
        reason:
          machine.cachedAtMs === null
            ? "Offline"
            : `Offline · last seen ${lastSeen(machine.cachedAtMs, now)}`,
        detail: null,
        retry: false,
      };
  }
}

function lastSeen(ms: number, now: number): string {
  const age = relativeTime(ms, now);
  return age === "now" ? "just now" : /\d$/.test(age) ? age : `${age} ago`;
}
