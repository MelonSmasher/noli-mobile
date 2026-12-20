import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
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

/**
 * `taken` carries the policy the machine stored; `unknown`: no reply came, so it may have.
 * `changed`: the machine's policy changed since the write was built, so it saved nothing of it.
 */
export type RoutingSendOutcome =
  | { readonly _tag: "taken"; readonly stored: RoutingPolicy }
  | { readonly _tag: "refused" }
  | { readonly _tag: "changed" }
  | { readonly _tag: "unknown" };

/**
 * The patch for one write. A machine that compares (`routingCompareAndSet`) is told what the write
 * was built on, and refuses it if another device changed routing since; older ones replace it.
 */
export const routingPatch = (
  accountRouting: RoutingPolicy,
  basedOn: RoutingPolicy,
  compares: boolean,
) => (compares ? { accountRouting, accountRoutingExpected: basedOn } : { accountRouting });

const isRoutingChanged = (failure: unknown): boolean =>
  typeof failure === "object" &&
  failure !== null &&
  "_tag" in failure &&
  failure._tag === "ServerSettingsError" &&
  "operation" in failure &&
  failure.operation === "routing-changed";

/** What a write's reply means. Cut off, or the connection lost before a reply: it may have taken it. */
export function routingReply(
  result: AtomCommandResult<{ readonly accountRouting: RoutingPolicy }, unknown>,
  cutOff: boolean,
): RoutingSendOutcome {
  if (result._tag === "Success") return { _tag: "taken", stored: result.value.accountRouting };
  if (isRoutingChanged(squashAtomCommandFailure(result))) return { _tag: "changed" };
  return cutOff || isAtomCommandOutcomeUnknown(result) ? { _tag: "unknown" } : { _tag: "refused" };
}

export interface RoutingWrite {
  readonly change: (current: RoutingPolicy) => RoutingPolicy;
  /** `basedOn` is the policy `policy` was built from, as the machine showed it. */
  readonly send: (policy: RoutingPolicy, basedOn: RoutingPolicy) => Promise<RoutingSendOutcome>;
  /** The machine has not shown this write: until it sends its settings again, edits are refused. */
  readonly unconfirmed: () => void;
  /** This write was not sent: an earlier one is still unconfirmed. */
  readonly dropped: () => void;
  /** This write was not saved: the machine's policy changed since this device read it. */
  readonly changed: () => void;
  /**
   * This write was not saved, refused as changed again on what fresh settings showed unchanged:
   * the machine runs a newer Noli, whose policy has a field this build does not know.
   */
  readonly newer: () => void;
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
  /**
   * Calls `onDelivery` on each fresh account of the machine's settings (their content changing,
   * or the machine connecting again); returns the unsubscribe. Watched only while edits are refused.
   */
  readonly watch: (onDelivery: () => void) => () => void;
  /** True once the machine shows the policy with this key; false if it has not after a while. */
  readonly shows: (key: string) => Promise<boolean>;
  readonly onPending: (count: number) => void;
}) {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  /**
   * Set while edits are refused until the machine sends its settings again: after a write it did
   * not confirm (`unconfirmed`), one it refused as built on a policy this device still shows
   * (`changed`), or one a newer machine refuses whatever this device shows (`newer`).
   */
  type Hold = "unconfirmed" | "changed" | "newer";
  let unconfirmed: { readonly unwatch: () => void; readonly kind: Hold; told: boolean } | undefined;
  const confirm = () => {
    unconfirmed?.unwatch();
    unconfirmed = undefined;
  };
  /**
   * The policy a write refused as changed was built on, kept while fresh settings still show it:
   * another refused on the same one then means the machine holds a policy this device cannot read
   * whole. The machine is newer. Forgotten as soon as the machine shows another policy, or takes
   * a write.
   */
  let refusedOn: string | undefined;
  /** Watches every delivery while `refusedOn` is set: any showing another policy forgets it. */
  let unwatchRefusal: (() => void) | undefined;
  const forgetRefusal = () => {
    unwatchRefusal?.();
    unwatchRefusal = undefined;
    refusedOn = undefined;
  };
  const rememberRefusal = (base: string) => {
    forgetRefusal();
    refusedOn = base;
    unwatchRefusal = machine.watch(() => {
      const shown = machine.read();
      if (shown === undefined || routingPolicyKey(shown) !== base) forgetRefusal();
    });
  };
  const hold = (kind: Hold) => {
    confirm();
    // A refusal was said already; an unconfirmed write is said by its caller.
    unconfirmed = { unwatch: machine.watch(confirm), kind, told: kind !== "unconfirmed" };
  };
  const settle = (change: 1 | -1) => {
    pending += change;
    // Each burst of edits made while refused is told once, the next burst again.
    if (pending === 0 && unconfirmed !== undefined) unconfirmed.told = false;
    machine.onPending(pending);
  };
  /** False, with nothing queued, while the machine's policy has not loaded. */
  const enqueue = (write: RoutingWrite): boolean => {
    if (machine.read() === undefined) return false;
    settle(1);
    tail = tail
      .then(async () => {
        const current = machine.read();
        if (current === undefined) return write.dropped();
        const next = write.change(current);
        if (routingPolicyKey(next) === routingPolicyKey(current)) return;
        if (unconfirmed !== undefined) {
          // Said once while edits are refused, not once per tap.
          if (!unconfirmed.told) {
            const tell = { unconfirmed: write.dropped, changed: write.changed, newer: write.newer };
            tell[unconfirmed.kind]();
          }
          unconfirmed.told = true;
          return;
        }
        let fresh = false;
        const unwatch = machine.watch(() => (fresh = true));
        let outcome: RoutingSendOutcome;
        const base = routingPolicyKey(current);
        let newer = false;
        try {
          outcome = await write.send(next, current);
          if (outcome._tag === "changed") {
            const shown = machine.read();
            // Refused again on what fresh settings still show: a newer machine, which refuses
            // every edit, so held and said once per burst.
            newer = refusedOn === base && shown !== undefined && routingPolicyKey(shown) === base;
            if (newer) {
              hold("newer");
            } else if (!fresh) {
              // Nothing fresh while it was in flight, so this device's copy is behind: later
              // edits wait for fresh settings rather than each being refused on the same base.
              rememberRefusal(base);
              hold("changed");
            } else {
              // Settings arrived meanwhile (perhaps before the refusal): not counted.
              forgetRefusal();
            }
          } else if (outcome._tag !== "refused") {
            forgetRefusal();
          }
        } finally {
          unwatch();
        }
        if (outcome._tag === "refused") return;
        if (outcome._tag === "changed") return newer ? write.newer() : write.changed();
        const confirmed =
          outcome._tag === "taken"
            ? await machine.shows(routingPolicyKey(outcome.stored))
            : // No reply, but the machine already shows it: it took the write.
              routingPolicyKey(machine.read() ?? current) === routingPolicyKey(next);
        if (!confirmed) {
          hold("unconfirmed");
          write.unconfirmed();
        }
      })
      // A fault of its own loses the edit: said to be, and the queue goes on.
      .catch(() => write.dropped())
      .finally(() => settle(-1))
      .catch(() => undefined);
    return true;
  };
  /** Resolves once every write queued so far has had its turn. */
  const settled = () => tail;
  return { enqueue, settled };
}
