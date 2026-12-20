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

/** `taken` carries the policy the machine stored; `unknown`: no reply came, so it may have. */
export type RoutingSendOutcome =
  | { readonly _tag: "taken"; readonly stored: RoutingPolicy }
  | { readonly _tag: "refused" }
  | { readonly _tag: "unknown" };

export interface RoutingWrite {
  readonly change: (current: RoutingPolicy) => RoutingPolicy;
  readonly send: (policy: RoutingPolicy) => Promise<RoutingSendOutcome>;
  /** The machine has not shown this write: until it sends its settings again, edits are refused. */
  readonly unconfirmed: () => void;
  /** This write was not sent: an earlier one is still unconfirmed. */
  readonly dropped: () => void;
}

/**
 * One machine's routing policy writes, one at a time: each is built from the policy the machine
 * shows when its turn comes, and the next waits until the machine shows exactly what it stored.
 * When it does not (no reply, or no sign of it for a while), edits are refused, and said to be,
 * until the machine sends its settings again.
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** What the machine last sent: a new value each time it sends its settings or its config. */
  readonly delivery: () => unknown;
  /** True once the machine shows the policy with this key; false if it has not after a while. */
  readonly shows: (key: string) => Promise<boolean>;
  readonly onPending: (count: number) => void;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  /** What the machine had last sent when a write went unconfirmed. */
  let unconfirmed: { readonly delivery: unknown } | undefined;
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
        if (unconfirmed !== undefined && machine.delivery() !== unconfirmed.delivery) {
          unconfirmed = undefined;
        }
        const current = machine.read();
        if (current === undefined || unconfirmed !== undefined) return write.dropped();
        const next = write.change(current);
        if (routingPolicyKey(next) === routingPolicyKey(current)) return;
        const outcome = await write.send(next);
        if (outcome._tag === "refused") return;
        if (
          outcome._tag === "unknown" ||
          !(await machine.shows(routingPolicyKey(outcome.stored)))
        ) {
          unconfirmed = { delivery: machine.delivery() };
          write.unconfirmed();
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
