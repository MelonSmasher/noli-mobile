import type { RoutingPolicy } from "@noli/contracts";

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(Reflect.get(value, key))]),
        )
      : value;

/** The same for the same policy, whatever order its keys came in. */
export const routingPolicyKey = (policy: RoutingPolicy): string =>
  JSON.stringify(canonical(policy));

/** `unknown`: no reply came, so the machine may still take it. */
export type RoutingSendOutcome = "taken" | "refused" | "unknown";

export interface RoutingWrite {
  readonly change: (current: RoutingPolicy) => RoutingPolicy;
  readonly send: (policy: RoutingPolicy) => Promise<RoutingSendOutcome>;
  /** This write was not sent: one before it was not confirmed, so its policy is not known. */
  readonly dropped: () => void;
}

/**
 * One machine's routing policy writes, one at a time, each built from what the machine shows then
 * and the next waiting until it shows exactly the policy sent. Writes queued behind one it never
 * shows (or that got no reply) are dropped, and said to be, not built on an out-of-date policy.
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** True once the machine shows the policy with this key; false if it has not after a while. */
  readonly shows: (key: string) => Promise<boolean>;
  readonly onPending: (count: number) => void;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  let unconfirmed = false;
  const settle = (change: 1 | -1) => {
    pending += change;
    // Once the queue has drained, the next write starts from what the machine shows again.
    if (pending === 0) unconfirmed = false;
    machine.onPending(pending);
  };
  /** False, with nothing queued, while the machine's policy has not loaded. */
  const enqueue = (write: RoutingWrite): boolean => {
    if (machine.read() === undefined) return false;
    settle(1);
    tail = tail
      .then(async () => {
        if (unconfirmed) return write.dropped();
        const current = machine.read();
        if (current === undefined) return write.dropped();
        const next = write.change(current);
        const key = routingPolicyKey(next);
        if (key === routingPolicyKey(current)) return;
        const outcome = await write.send(next);
        if (outcome === "unknown" || (outcome === "taken" && !(await machine.shows(key)))) {
          unconfirmed = true;
        }
      })
      .catch(() => undefined)
      .finally(() => settle(-1))
      .catch(() => undefined);
    return true;
  };
  /** Resolves once every write queued so far has had its turn. */
  const settled = () => tail;
  return { enqueue, settled };
}
