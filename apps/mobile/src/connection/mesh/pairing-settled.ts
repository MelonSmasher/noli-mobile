import type { MeshError } from "../../../modules/noli-mesh/src/errors";
import type { StatusSnapshot } from "../../../modules/noli-mesh/src/status";

/** A pairing's window is 120 s (`noli_mesh_pair_start`): no confirmed pairing waits longer. */
export const PAIRING_SETTLE_LIMIT_MS = 130_000;

/** The status stream, as `NoliMesh` gives it. */
export interface PairingStatusSource {
  readonly subscribe: (
    listener: (snapshot: StatusSnapshot) => void,
    onError?: (error: MeshError) => void,
  ) => () => void;
}

/**
 * Settles once a confirmed pairing is no longer `approved` (stored, failed or gone), the node
 * closes, or `limitMs` passes. `noli_mesh_pair_confirm` returns once the confirmation is queued;
 * Mesh Core stores the pairing only when the server acknowledges it. Never fails.
 */
export function untilPairingSettles(
  requestId: string,
  status: PairingStatusSource,
  limitMs: number = PAIRING_SETTLE_LIMIT_MS,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const timer = setTimeout(finish, limitMs);
    unsubscribe = status.subscribe(
      (snapshot) => {
        const pairing = snapshot.status.pairings.find(
          (candidate) => candidate.request_id === requestId,
        );
        // Still pending can only be a snapshot from before the confirm, which needs `approved`.
        if (pairing?.state !== "approved" && pairing?.state !== "pending") finish();
      },
      (error) => {
        // A closed node stores nothing more; any other failure is retried by the stream.
        if (error.code === "not_started" || error.code === "handle") finish();
      },
    );
    // The subscription may have answered at once, before `unsubscribe` was set.
    if (done) unsubscribe();
  });
}
