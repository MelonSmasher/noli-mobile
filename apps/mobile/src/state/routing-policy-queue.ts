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
/** How long a reply's policy outranks the settings shown while the machine has not shown it. */
export const REPLIED_MS = 30_000;

/**
 * One machine's routing policy writes, one at a time, each built from the newest policy known:
 * the one the machine replied it stored for the last write until it shows that policy (settings
 * it shows before then are older), then what it shows. After a write with no reply, later writes
 * are refused, and said to be, until the settings change, it shows that write, or a while passes.
 */
export function makeRoutingWriteQueue(machine: {
  /** The policy the machine shows now; undefined before it loads. */
  readonly read: () => RoutingPolicy | undefined;
  /** The machine's settings as last sent: a new one only when their content changes. */
  readonly revision: () => unknown;
  /** Calls `onChange` whenever the machine sends its settings; returns the unsubscribe. */
  readonly watch: (onChange: () => void) => () => void;
  readonly onPending: (count: number) => void;
  readonly now: () => number;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  /** The last reply's stored policy, which the machine has not shown yet. */
  let replied:
    | {
        readonly policy: RoutingPolicy;
        readonly key: string;
        readonly at: number;
        readonly unwatch: () => void;
      }
    | undefined;
  const forgetReply = () => {
    replied?.unwatch();
    replied = undefined;
  };
  /** Watched as the machine's settings arrive, not only at a write's turn: what shows after it is newer. */
  const seen = () => {
    const shown = machine.read();
    if (replied !== undefined && shown !== undefined && routingPolicyKey(shown) === replied.key) {
      forgetReply();
    }
  };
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
    seen();
    if (replied !== undefined && machine.now() - replied.at >= REPLIED_MS) forgetReply();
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
        const outcome = await write.send(next);
        if (outcome._tag === "taken") {
          // The machine sends its settings in order: until this phone has them up to this write,
          // what it shows is older than what it stored.
          forgetReply();
          replied = {
            policy: outcome.stored,
            key: routingPolicyKey(outcome.stored),
            at: machine.now(),
            unwatch: machine.watch(seen),
          };
          seen();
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
