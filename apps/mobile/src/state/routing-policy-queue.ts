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
  /** This write went out, but the machine has not confirmed it: what it holds is not known. */
  readonly unconfirmed: () => void;
  /** This write was not sent: an earlier one is still unconfirmed. */
  readonly dropped: () => void;
}

/** How long writes stay refused after an unconfirmed one when the machine's settings never change. */
export const UNCONFIRMED_MS = 120_000;

/**
 * One machine's routing policy writes, one at a time, each built from what the machine shows then
 * and the next waiting until it shows exactly the policy sent. After one it does not confirm,
 * later writes are refused, and said to be, until its settings change, it shows that write, or
 * `UNCONFIRMED_MS` pass with neither (that write, then, most likely never applied).
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** The machine's settings as last sent: a new one only when their content changes. */
  readonly revision: () => unknown;
  /** True once the machine shows the policy with this key; false if it has not after a while. */
  readonly shows: (key: string) => Promise<boolean>;
  readonly onPending: (count: number) => void;
  readonly now: () => number;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  let unconfirmed:
    | { readonly revision: unknown; readonly sent: string; readonly at: number }
    | undefined;
  const settle = (change: 1 | -1) => {
    pending += change;
    machine.onPending(pending);
  };
  const confirmed = (current: RoutingPolicy) => {
    if (
      unconfirmed !== undefined &&
      (machine.revision() !== unconfirmed.revision ||
        routingPolicyKey(current) === unconfirmed.sent ||
        machine.now() - unconfirmed.at >= UNCONFIRMED_MS)
    ) {
      unconfirmed = undefined;
    }
    return unconfirmed === undefined;
  };
  /** False, with nothing queued, while the machine's policy has not loaded. */
  const enqueue = (write: RoutingWrite): boolean => {
    if (machine.read() === undefined) return false;
    settle(1);
    tail = tail
      .then(async () => {
        const current = machine.read();
        if (current === undefined || !confirmed(current)) return write.dropped();
        const next = write.change(current);
        const key = routingPolicyKey(next);
        if (key === routingPolicyKey(current)) return;
        const before = machine.revision();
        const outcome = await write.send(next);
        if (outcome === "unknown" || (outcome === "taken" && !(await machine.shows(key)))) {
          // Taken: the machine sends its settings before it replies, so a change since this write
          // went out holds it (or a later one). No reply: only a change from here on is new.
          const revision = outcome === "taken" ? before : machine.revision();
          unconfirmed = { revision, sent: key, at: machine.now() };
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
