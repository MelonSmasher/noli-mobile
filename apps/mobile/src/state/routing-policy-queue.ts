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
  /** This write got no reply: whether the machine holds it is not known. */
  readonly unconfirmed: () => void;
  /** This write was not sent: an earlier one is still unconfirmed. */
  readonly dropped: () => void;
}

/** How long writes stay refused after one with no reply when the machine's settings never change. */
export const UNCONFIRMED_MS = 120_000;

/**
 * One machine's routing policy writes, one at a time, each built from the newest policy known:
 * what the machine shows, or what it replied it stored for the write before, while it has not
 * shown a settings change since. After a write with no reply, later writes are refused, and said
 * to be, until the settings change, the machine shows that write, or `UNCONFIRMED_MS` pass.
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** The machine's settings as last sent: a new one only when their content changes. */
  readonly revision: () => unknown;
  readonly onPending: (count: number) => void;
  readonly now: () => number;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  /** A reply's stored policy the machine has not shown yet, until its settings change. */
  let replied: { readonly policy: RoutingPolicy; readonly revision: unknown } | undefined;
  let unconfirmed:
    | { readonly revision: unknown; readonly sent: string; readonly at: number }
    | undefined;
  const settle = (change: 1 | -1) => {
    pending += change;
    machine.onPending(pending);
  };
  /** The newest policy known, or undefined while a write with no reply is unresolved. */
  const latest = (): RoutingPolicy | undefined => {
    const shown = machine.read();
    if (shown === undefined) return undefined;
    if (
      unconfirmed !== undefined &&
      (machine.revision() !== unconfirmed.revision ||
        routingPolicyKey(shown) === unconfirmed.sent ||
        machine.now() - unconfirmed.at >= UNCONFIRMED_MS)
    ) {
      unconfirmed = undefined;
    }
    if (unconfirmed !== undefined) return undefined;
    if (replied !== undefined && machine.revision() !== replied.revision) replied = undefined;
    return replied?.policy ?? shown;
  };
  /** False, with nothing queued, while the machine's policy has not loaded. */
  const enqueue = (write: RoutingWrite): boolean => {
    if (machine.read() === undefined) return false;
    settle(1);
    tail = tail
      .then(async () => {
        const current = latest();
        if (current === undefined) return write.dropped();
        const next = write.change(current);
        if (routingPolicyKey(next) === routingPolicyKey(current)) return;
        const before = machine.revision();
        const outcome = await write.send(next);
        if (outcome._tag === "taken") {
          const shown = machine.read();
          // The machine sends its settings before it replies: unchanged since this write went
          // out, and not showing what it stored, its settings have not reached this phone yet.
          replied =
            machine.revision() === before &&
            (shown === undefined || routingPolicyKey(shown) !== routingPolicyKey(outcome.stored))
              ? { policy: outcome.stored, revision: before }
              : undefined;
        } else if (outcome._tag === "unknown") {
          unconfirmed = {
            revision: machine.revision(),
            sent: routingPolicyKey(next),
            at: machine.now(),
          };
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
