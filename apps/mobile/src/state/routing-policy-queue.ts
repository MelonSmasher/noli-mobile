import type { RoutingPolicy } from "@noli/contracts";

export const routingPolicyKey = (policy: RoutingPolicy): string => JSON.stringify(policy);

export interface RoutingWrite {
  readonly change: (current: RoutingPolicy) => RoutingPolicy;
  /** Sends the whole policy; true once the machine took it. */
  readonly send: (policy: RoutingPolicy) => Promise<boolean>;
}

/**
 * One machine's routing policy writes, one at a time. Each is built when its turn comes, from
 * the policy the machine shows then, and the next waits until the machine shows it (or a while),
 * so a write never undoes one before it and a refused one is never carried into the next.
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** Resolves once the machine shows a policy other than `before`, or after a while. */
  readonly shows: (before: string) => Promise<void>;
  readonly onPending: (count: number) => void;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  const settle = (change: 1 | -1) => {
    pending += change;
    machine.onPending(pending);
  };
  /** False, with nothing queued, while the machine's policy has not loaded. */
  const enqueue = (write: RoutingWrite): boolean => {
    if (machine.read() === undefined) return false;
    settle(1);
    tail = tail
      .then(async () => {
        const current = machine.read();
        if (current === undefined) return;
        const next = write.change(current);
        const before = routingPolicyKey(current);
        if (routingPolicyKey(next) === before) return;
        if (await write.send(next)) await machine.shows(before);
      })
      .catch(() => undefined)
      .finally(() => settle(-1));
    return true;
  };
  /** Resolves once every write queued so far has had its turn. */
  const settled = () => tail;
  return { enqueue, settled };
}
