import type { NodeStatus } from "../../../modules/noli-runtime";
import type { ClearCacheReport } from "../../data";
import type { MeshPort } from "./port";
import { forgetOutcome, type RecoveryOutcome, resetOutcome, type StepResult } from "./outcomes";

/** What the phone keeps per server besides the pin: cached threads and drafts (src/data). */
export interface LocalData {
  /** Closes the server's streams and deletes its cache and drafts on this phone. */
  forgetServer(machineId: string): Promise<void>;
  /**
   * Closes every stream and deletes every cache and draft on this phone.
   * Rejects only when nothing was deleted; resolved, the disk is cleared and
   * the report says what was left over.
   */
  clearCache(): Promise<CacheLeftovers>;
}

/** What a committed Clear cache left (src/data `ClearCacheReport`). */
export type CacheLeftovers = Pick<ClearCacheReport, "filesLeft" | "refreshError">;

const step = (run: () => Promise<void>): Promise<StepResult> =>
  run().then(
    (): StepResult => ({ ok: true }),
    (error: unknown): StepResult => ({ ok: false, error }),
  );

/**
 * The node's status read once the failed command settled, or null if it
 * can't be read. Never the streamed snapshot: an unrelated one can arrive
 * during the call, and the one the change published can still be on its way.
 */
const statusNow = (port: MeshPort): Promise<NodeStatus | null> => port.status().catch(() => null);

/**
 * Forget: the pin first (which closes the server's transports), then the
 * server's local data. Whether the pin is gone is read back from the node's
 * status, not inferred from the error: a pin that is still there leaves the
 * cache alone, because the phone is still paired with the machine.
 */
export async function forgetMachine(
  port: MeshPort,
  data: LocalData,
  machine: { readonly instanceId: string; readonly name: string },
): Promise<RecoveryOutcome> {
  const pin = await step(() => port.forget(machine.instanceId));
  const status = pin.ok ? null : await statusNow(port);
  const unpaired =
    pin.ok ||
    (status !== null && !status.servers.some((s) => s.instance_id === machine.instanceId));
  if (!unpaired) return forgetOutcome({ machine: machine.name, pin, unpaired, cache: null });
  const cache = await step(() => data.forgetServer(machine.instanceId));
  return forgetOutcome({ machine: machine.name, pin, unpaired, cache });
}

/**
 * Reset: the core's log out and reset first (which closes every transport and
 * rotates the identity), then every local cache. Whether the identity was
 * replaced is read back from the node's status after a failure: the core can
 * commit the reset and then fail a later step. A reset that changed nothing
 * (keychain locked) keeps the cache too.
 */
export async function resetPhone(port: MeshPort, data: LocalData): Promise<RecoveryOutcome> {
  const before = (await statusNow(port)) ?? port.latestStatus()?.status ?? null;
  const reset = await step(() => port.reset());
  const status = reset.ok ? null : await statusNow(port);
  const committed =
    reset.ok || (status !== null && before !== null && status.instance_id !== before.instance_id);
  if (!committed) return resetOutcome({ reset, committed, cache: null });
  let leftovers: CacheLeftovers | null = null;
  const cache = await step(async () => {
    leftovers = await data.clearCache();
  });
  return resetOutcome({ reset, committed, cache, leftovers });
}
