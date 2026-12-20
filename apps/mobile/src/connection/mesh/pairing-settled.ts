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
 * closes, `signal` aborts (as null), or `limitMs` passes. `noli_mesh_pair_confirm` returns once the confirmation is queued;
 * Mesh Core stores the pairing only when the server acknowledges it. Never fails; gives the
 * machine's instance id when the pairing was stored, else null.
 */
export function untilPairingSettles(
  requestId: string,
  status: PairingStatusSource,
  signal?: AbortSignal,
  limitMs: number = PAIRING_SETTLE_LIMIT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (paired: string | null = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      unsubscribe?.();
      resolve(paired);
    };
    const aborted = () => finish();
    const timer = setTimeout(finish, limitMs);
    if (signal?.aborted === true) finish();
    signal?.addEventListener("abort", aborted);
    unsubscribe = status.subscribe(
      (snapshot) => {
        const pairing = snapshot.status.pairings.find(
          (candidate) => candidate.request_id === requestId,
        );
        // Still pending can only be a snapshot from before the confirm, which needs `approved`.
        if (pairing?.state === "complete") finish(pairing.instance_id);
        else if (pairing?.state !== "approved" && pairing?.state !== "pending") finish();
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
