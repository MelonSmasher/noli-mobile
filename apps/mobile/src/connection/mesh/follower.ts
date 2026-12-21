import {
  type ConnectionAttemptError,
  type ConnectionBlockedError,
  EnvironmentNotRegisteredError,
  EnvironmentRegistry,
  meshConnectionId,
  PlatformEnvironmentRemovalError,
} from "@noli/client-runtime/connection";
import type { ConnectionPersistenceError } from "@noli/client-runtime/platform";
import type { EnvironmentId } from "@noli/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  type ExchangeAnswer,
  type MachineRoute,
  type Verdict,
  machineRegistration,
  readDescriptor,
  readSessionAnswer,
  retiredRegistration,
  sessionRequestBody,
} from "./session";
import {
  type MeshMachineStore,
  type MeshMachineStoreError,
  type MeshMachinesDocument,
  type RetiredBinding,
  type StoredMachine,
  forgettingOf,
  type ResetIntent,
  withForgetting,
  withResetting,
} from "./machines-document";

/** The native module's surface the follower uses (`apps/mobile/modules/noli-mesh`). */
export interface MeshNative {
  readonly start: () => Promise<{ readonly forwardedDial: boolean }>;
  readonly forget: (instanceId: string) => Promise<void>;
  readonly pairConfirm: (requestId: string) => Promise<void>;
  /** Settles once a confirmed pairing is stored or failed, or `signal` aborts (`untilPairingSettles`). */
  readonly pairingSettled: (requestId: string, signal: AbortSignal) => Promise<string | null>;
  /**
   * Each status snapshot's paired machines and whether the node is enabled, and `onClosed` when
   * the status stream finds the node not running (it closed, or lost its handle). Returns the
   * unsubscribe.
   */
  readonly onPairedMachines: (
    listener: (machines: ReadonlyArray<PairedMachine>, enabled: boolean) => void,
    onClosed: () => void,
  ) => () => void;
  readonly bind: (instanceId: string) => Promise<{ readonly port: number }>;
  readonly setForwarding: (instanceId: string, forwarding: boolean) => Promise<unknown>;
  readonly lifecycle: () => Promise<MeshLifecycle>;
  readonly onLifecycle: (listener: (event: MeshLifecycle) => void) => () => void;
  readonly onMachineChanged: (listener: (event: MachineEvent) => void) => () => void;
  readonly waitReady: (instanceId: string, timeoutMs: number) => Promise<void>;
  readonly session: (instanceId: string, body: string) => Promise<ExchangeAnswer>;
  readonly descriptor: (instanceId: string) => Promise<ExchangeAnswer>;
  readonly enable: () => Promise<void>;
  readonly disconnect: () => Promise<void>;
  readonly reset: () => Promise<void>;
  /** This device's own instance id, read from the node: a reset replaces it. */
  readonly identity: () => Promise<string>;
  /** Whether the node is enabled now, as its status says. */
  readonly enabled: () => Promise<boolean>;
  readonly acknowledgeStateReset: () => Promise<void>;
  /**
   * Read from the node, not the status stream: the instances Mesh Core pairs, and those its last
   * discovery found online (stale or empty until one ran, so it can only ever refuse).
   */
  readonly presence: () => Promise<{
    readonly paired: ReadonlyArray<string>;
    readonly online: ReadonlyArray<string>;
  }>;
}

/**
 * A machine Mesh Core pairs that has no registration yet: it refused this phone before its
 * environment was known, it runs a Noli older than 0.2 (no descriptor), or another record holds
 * the environment it reports.
 */
export interface PendingMachine {
  readonly instanceId: string;
  readonly name: string;
  readonly reason: "denied" | "older" | "waiting";
  /** The stored machine holding the environment it waits for, if one does. */
  readonly holder?: {
    readonly instanceId: string;
    readonly environmentId: EnvironmentId;
    readonly label: string;
  };
}

/** A stored binding as a destructive command names it: the machine and the environment it holds. */
export interface MeshBinding {
  readonly instanceId: string;
  readonly environmentId: EnvironmentId;
}

/** A command would delete more than the user was told: they are asked again. */
export class MeshTargetsChangedError extends Schema.TaggedError<MeshTargetsChangedError>()(
  "MeshTargetsChangedError",
  {},
) {}

/**
 * A hand-over the follower cannot make: the machine no longer waits for that claim, or the
 * holder's machine answers, so it is another machine.
 */
export class MeshHandOverError extends Schema.TaggedError<MeshHandOverError>()(
  "MeshHandOverError",
  { reason: Schema.Literals(["not_waiting", "holder_online", "claimant_unreachable"]) },
) {}

export interface MeshLifecycle {
  readonly phase: "background" | "foreground";
  /** Decimal u64 that moves at every background and foreground: an older one is stale. */
  readonly epoch: string;
  readonly listeners: ReadonlyArray<{ readonly instanceId: string; readonly port: number }>;
}

export class MeshNativeClient extends Context.Service<MeshNativeClient, MeshNative>()(
  "@noli/mobile/connection/mesh/follower/MeshNativeClient",
) {}

export class MeshMachineStoreService extends Context.Service<
  MeshMachineStoreService,
  MeshMachineStore
>()("@noli/mobile/connection/mesh/follower/MeshMachineStoreService") {}

export interface MeshFollowerOptions {
  readonly clientVersion: string;
  /** How long a session stays fresh before it is asked again while a machine forwards. */
  readonly refreshEvery?: Duration.Input;
  /** The first pause, and the longest, between retries after a failure that is not a verdict. */
  readonly initialBackoff?: Duration.Input;
  readonly maxBackoff?: Duration.Input;
}

/** A native call's failure code (`MeshError.code`), or `internal`. */
const codeOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : "internal";

/** A native Mesh call failed, with the module's error code and, for the logs, its message. */
export class MeshNativeCallError extends Schema.TaggedError<MeshNativeCallError>()(
  "MeshNativeCallError",
  { code: Schema.String, detail: Schema.optionalKey(Schema.String) },
) {}

const isNativeCallError = Schema.is(MeshNativeCallError);

/** More pairing confirms than can be in flight at once: the acknowledgement takes them all. */
const PAIRING_CONFIRMS = 64;

/** A node open this long before it closes was not failing: the next reopen starts the backoff over. */
const STABLE_OPEN_MS = 30_000;

const call = <A>(run: () => Promise<A>): Effect.Effect<A, MeshNativeCallError> =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      new MeshNativeCallError({
        code: codeOf(error),
        ...(error instanceof Error ? { detail: error.message } : {}),
      }),
  });

/** How one turn of a machine's loop ended. */
type Step =
  | { readonly _tag: "again"; readonly after: "refresh" | "backoff" | "now" | "once" }
  /** A verdict: nothing more until a retry or the next foreground. */
  | { readonly _tag: "settled" }
  /** Mesh Core does not pair it now, or the node is not running: the next status change asks again. */
  | { readonly _tag: "idle" };

type MachineEvent = { readonly instanceId: string; readonly port: number; readonly reason: string };
type PairedMachine = { readonly instanceId: string; readonly name: string };

// Failures after which the native transport withheld the guard (its listener refuses): the
// machine is suspended. Any other failure (unreachable, a timeout, busy) changes nothing natively.
const WITHHELD = new Set(["protocol", "too_large"]);

// Start failures only the user can end (a reset, a new build): nothing retries them.
const START_FINAL = new Set([
  "state_unreadable",
  "reset_incomplete",
  "abi_mismatch",
  "unsupported",
]);

export interface MeshFollower {
  /**
   * Forget: the machine's registration and its cached data, drafts and outbox go. Given the
   * machine the user was shown (`instanceId`), nothing is deleted when another machine holds the
   * environment now (`takenOver`, also a retired environment a machine took back), that machine
   * moved to another environment meanwhile (`moved`), or neither is there any more (`changed`).
   */
  readonly forget: (
    environmentId: EnvironmentId,
    instanceId?: string,
  ) => Effect.Effect<
    "forgotten" | "takenOver" | "moved" | "changed",
    | MeshNativeCallError
    | MeshMachineStoreError
    | EnvironmentNotRegisteredError
    | PlatformEnvironmentRemovalError
    | ConnectionPersistenceError
    | ConnectionAttemptError
  >;
  readonly setEnabled: (
    environmentId: EnvironmentId,
    enabled: boolean,
  ) => Effect.Effect<
    void,
    | MeshMachineStoreError
    | EnvironmentNotRegisteredError
    | ConnectionPersistenceError
    | ConnectionBlockedError
  >;
  /**
   * Asks the machine for a fresh session now and tells the registry to reconnect: a suspended
   * machine connects once that session lets its listener forward.
   */
  readonly retry: (environmentId: EnvironmentId) => Effect.Effect<void>;
  /**
   * Forget for a paired machine with no registration: it loses its pairing in Mesh Core.
   * `nowRegistered`: it was learned meanwhile, nothing was done, and Forget of its environment
   * (which deletes data) is the user's to confirm.
   */
  readonly forgetPaired: (
    instanceId: string,
  ) => Effect.Effect<"forgotten" | "nowRegistered", MeshNativeCallError | MeshMachineStoreError>;
  /**
   * Acknowledges a machine's earlier environment: only that retired binding and its data go,
   * never a machine (but one whose Forget has not finished, which is finished). `takenOver`: a
   * machine took it back meanwhile, and nothing was deleted.
   */
  readonly forgetRetired: (
    binding: MeshBinding,
  ) => Effect.Effect<
    "forgotten" | "takenOver" | "changed",
    | MeshNativeCallError
    | MeshMachineStoreError
    | EnvironmentNotRegisteredError
    | PlatformEnvironmentRemovalError
    | ConnectionPersistenceError
    | ConnectionAttemptError
  >;
  /**
   * Retry for a paired machine by its instance, registered or not (a Pair again's completion, a
   * row with no registration yet); a stored one's registration is asked to reconnect now too.
   */
  readonly retryMachine: (instanceId: string) => Effect.Effect<void>;
  /**
   * The waiting machine takes the place of the stored record that holds its environment: the
   * environment, its data and the switch. Not while the holder's machine answers; a pin Mesh
   * Core keeps for it (a reinstalled machine's old key) is forgotten there.
   */
  readonly handOver: (claim: {
    readonly instanceId: string;
    readonly holderInstanceId: string;
    readonly environmentId: EnvironmentId;
  }) => Effect.Effect<void, MeshHandOverError | MeshNativeCallError | MeshMachineStoreError>;
  /** Every machine stopped, then the node disconnected; and enabled again. */
  readonly turnOff: Effect.Effect<void, MeshNativeCallError>;
  readonly turnOn: Effect.Effect<void, MeshNativeCallError>;
  /** The environments a reset of this phone's identity deletes: every stored binding's. */
  readonly resetTargets: Effect.Effect<ReadonlyArray<MeshBinding>, MeshMachineStoreError>;
  /**
   * Every machine stopped, the phone's identity reset, then the bindings the user was told of
   * forgotten, and only those, each as it was (a machine's environment, or a retired one). A
   * binding beyond them at the start fails the command, with nothing done.
   */
  readonly resetIdentity: (
    expected: ReadonlyArray<MeshBinding>,
  ) => Effect.Effect<
    "done" | "leftover" | "incomplete",
    | MeshTargetsChangedError
    | MeshNativeCallError
    | MeshMachineStoreError
    | PlatformEnvironmentRemovalError
  >;
  /**
   * The environments acknowledging a state reset deletes: the bindings of machines Mesh Core no
   * longer pairs (the reset dropped their pairings), not those paired since.
   */
  readonly stateResetTargets: Effect.Effect<
    ReadonlyArray<MeshBinding>,
    MeshNativeCallError | MeshMachineStoreError
  >;
  /** Those bindings forgotten, then the reset acknowledged; `expected` as for `resetIdentity`. */
  readonly acknowledgeStateReset: (
    expected: ReadonlyArray<MeshBinding>,
  ) => Effect.Effect<
    void,
    | MeshTargetsChangedError
    | MeshNativeCallError
    | MeshMachineStoreError
    | PlatformEnvironmentRemovalError
  >;
  /** Opens the node, as the first foreground does; fails with why it would not start. */
  readonly start: Effect.Effect<void, MeshNativeCallError>;
  /**
   * Confirms a pairing the user compared. Never while a state-reset acknowledgement deletes, which
   * waits for one in flight: a pairing confirmed then would lose the binding it just made.
   */
  readonly confirmPairing: (requestId: string) => Effect.Effect<void, MeshNativeCallError>;
  readonly pending: SubscriptionRef.SubscriptionRef<ReadonlyMap<string, PendingMachine>>;
  /**
   * The stored record's machines: those registered, whether or not the registry has installed
   * them yet. Empty until startup reads the record.
   */
  readonly stored: SubscriptionRef.SubscriptionRef<ReadonlyArray<StoredMachine>>;
  /** The bindings the stored record lists as being forgotten: removals not finished yet. */
  readonly forgetting: SubscriptionRef.SubscriptionRef<ReadonlyArray<RetiredBinding>>;
  /** Machines that refused this phone (a denied verdict), stored or not: Settings offers Pair again. */
  readonly denied: SubscriptionRef.SubscriptionRef<ReadonlySet<string>>;
  /**
   * Whether a machine is paired: stored (switched off counts), or reported by Mesh Core with no
   * registration yet. A retired environment alone does not count. Reads the stored machines first
   * if startup has not, fails if they cannot be read, and never opens the node.
   */
  readonly hasMachines: Effect.Effect<boolean, MeshMachineStoreError>;
}

export class MeshFollowerService extends Context.Service<MeshFollowerService, MeshFollower>()(
  "@noli/mobile/connection/mesh/follower/MeshFollowerService",
) {}

const toMillis = (input: Duration.Input) => Duration.toMillis(Duration.fromInputUnsafe(input));

const sameMachines = (a: ReadonlyArray<StoredMachine>, b: ReadonlyArray<StoredMachine>) =>
  a.length === b.length &&
  a.every((machine, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      machine.instanceId === other.instanceId &&
      machine.environmentId === other.environmentId &&
      machine.label === other.label &&
      machine.enabled === other.enabled &&
      machine.forgetting === other.forgetting
    );
  });

const EMPTY_ROUTE: MachineRoute = { port: 0, token: "", verdict: null };

/**
 * The Mesh route follower (section 5.2 of .noli-port/PORT-PLAN.md). One per process. It keeps the
 * paired machines' registrations and applies each complete snapshot to the registry itself, and
 * for each machine, while the app is in the foreground: wait until it is reachable, open a fresh
 * session, and only once its listener forwards end its suspension.
 */
export const make = Effect.fn("mobile.mesh.makeFollower")(function* (options: MeshFollowerOptions) {
  const native = yield* MeshNativeClient;
  const store = yield* MeshMachineStoreService;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const refreshMs = toMillis(options.refreshEvery ?? "20 seconds");
  const initialBackoffMs = toMillis(options.initialBackoff ?? "1 second");
  const maxBackoffMs = toMillis(options.maxBackoff ?? "30 seconds");
  const body = sessionRequestBody(options.clientVersion);

  const document = yield* Ref.make<MeshMachinesDocument>({ machines: [], retired: [] });
  const forgetting = yield* SubscriptionRef.make<ReadonlyArray<RetiredBinding>>([]);
  const stored = yield* SubscriptionRef.make<ReadonlyArray<StoredMachine>>([]);
  /**
   * The stored record as now, its machines, and the removals it lists or a Forget marked on a
   * machine, which Settings shows as under way.
   */
  const setDocument = (next: MeshMachinesDocument) =>
    Ref.set(document, next).pipe(
      Effect.andThen(
        SubscriptionRef.updateSome(stored, (current) =>
          sameMachines(current, next.machines) ? Option.none() : Option.some(next.machines),
        ),
      ),
      Effect.andThen(
        SubscriptionRef.updateSome(forgetting, (current) => {
          const listed = [
            ...forgettingOf(next),
            ...next.machines
              .filter((machine) => machine.forgetting === true)
              .map(({ instanceId, environmentId, label }) => ({
                instanceId,
                environmentId,
                label,
              })),
          ];
          const same =
            listed.length === current.length &&
            listed.every((binding) =>
              current.some(
                (other) =>
                  other.instanceId === binding.instanceId &&
                  other.environmentId === binding.environmentId &&
                  other.label === binding.label,
              ),
            );
          return same ? Option.none() : Option.some(listed);
        }),
      ),
    );
  const routes = yield* Ref.make<ReadonlyMap<string, MachineRoute>>(new Map());
  /** Machines whose verdict is that they refused this phone, published for Settings. */
  const denied = yield* SubscriptionRef.make<ReadonlySet<string>>(new Set());
  const foreground = yield* Ref.make(false);
  /** The newest lifecycle epoch handled: an older event or snapshot is stale. */
  const epoch = yield* Ref.make(-1n);
  /** Machines whose loop ended on a verdict: only a retry or the next foreground asks them again. */
  const settled = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines whose descriptor was read this foreground: their stored binding is current. */
  const verified = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines forwarding now: a transient failure leaves them as they are. */
  const live = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines a Forget or a switch-off holds: no loop starts for them, and no event acts on them. */
  const held = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Environments whose switch-off the registry could not take yet (not installed): each apply tries again. */
  const pendingOff = new Set<EnvironmentId>();
  /**
   * The stored record's `forgetting` the registry has held in this process: each apply checks which
   * it has let go, and those leave the record. A later Forget tries one again.
   */
  const removing = new Set<EnvironmentId>();
  const pairedNames = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const pending = yield* SubscriptionRef.make<ReadonlyMap<string, PendingMachine>>(new Map());
  /** Machines one descriptor read answered 404: the next read, after a backoff, decides. */
  const olderOnce = new Set<string>();
  /** The user turned Mesh off: no loop starts until it is turned on. */
  const off = yield* Ref.make(false);
  /**
   * Until the user turns Mesh off or on here, whether it is off is read from the node's first
   * status (the node keeps it across launches). Not after: a snapshot from before a command can
   * arrive after it.
   */
  let offFromStatus = true;
  /** Stored machines Mesh Core no longer pairs, already suspended: each status does not repeat it. */
  const absent = yield* Ref.make<ReadonlySet<string>>(new Set());
  /**
   * Each machine's readiness wait still out, with the lifecycle epoch it was asked in. A native wait
   * cannot be cancelled, so a loop that replaces another in the same epoch shares it; one from an
   * earlier epoch ends `cancelled`, so a new one is asked.
   */
  const waits = new Map<string, { readonly epoch: bigint; readonly done: Promise<void> }>();
  /** The lifecycle epoch in which each machine was last found ready: refreshes then skip the wait. */
  const readyIn = new Map<string, bigint>();
  /**
   * When each machine last answered as itself (a descriptor, a session, a denial, a forward), and
   * when each waiting machine's claim was first made, on one running count: a hand-over never
   * takes a record whose machine answered after the claim, since both answering is two machines.
   */
  let moment = 0;
  const answeredAt = new Map<string, number>();
  /** Each claim's first moment, with the environment it claims: a changed claim is a new one. */
  const claimedAt = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly at: number }
  >();
  const noteAnswer = (instanceId: string) => {
    moment += 1;
    answeredAt.set(instanceId, moment);
  };
  const answered = (instanceId: string) => Effect.sync(() => noteAnswer(instanceId));
  /**
   * A native exchange whose answer (a denial among them) is kept as the machine answering when it
   * comes back, whether or not anyone still waits for it: a turn a command ended, say.
   */
  const exchange = (instanceId: string, run: () => Promise<ExchangeAnswer>) =>
    call(() => {
      const asked = run();
      void asked.then(
        () => noteAnswer(instanceId),
        (error: unknown) => {
          // A refusal, or a response it could not read, came from the machine all the same.
          if (["denied", "protocol", "too_large"].includes(codeOf(error))) noteAnswer(instanceId);
        },
      );
      return asked;
    });
  /**
   * The newest lifecycle epoch reported, as the native module reports it, before the queued
   * report is handled: a hand-over never outlasts a transition still waiting in the queue.
   */
  let reportedEpoch = -1n;
  /**
   * Machines with a turn under way, each marked by its own loop: an event lets that turn's answer
   * decide rather than end it, and a loop that ends clears only its own mark.
   */
  const turning = new Map<string, object>();
  /**
   * One per machine: a turn ending a suspension, an event suspending it, and a loop deciding when
   * to ask again take turns, so a stop is never missed between them.
   */
  const machineLocks = new Map<string, Semaphore.Semaphore>();
  const exclusive = (instanceId: string) => {
    let lock = machineLocks.get(instanceId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      machineLocks.set(instanceId, lock);
    }
    return lock.withPermits(1);
  };
  /** Ending a machine's loop and starting the next is one step: two never run for one machine. */
  const loopLock = yield* Semaphore.make(1);
  /**
   * Machines whose next grant clears a verdict the connection reached itself: the user asked again
   * (Retry, or switching on), or a new token showed a restarted server. Kept until that grant.
   */
  const recheck = new Set<string>();
  /** How often each machine's forwarding was stopped: a turn that forwards checks none came between. */
  const stops = new Map<string, number>();
  const loops = yield* FiberMap.make<string>();
  /** Retries a start that failed for a passing reason, while the app is in the foreground. */
  const starting = yield* FiberHandle.make();
  const applyLock = yield* Semaphore.make(1);
  /** Pairing confirms take one permit each; a state-reset acknowledgement's deletion takes all. */
  const pairingGate = yield* Semaphore.make(PAIRING_CONFIRMS);
  /**
   * Commands that hold machines or delete, one at a time: what a launch finishes runs beside the
   * user's commands, and a hold one ends would end another's.
   */
  const commandLock = yield* Semaphore.make(1);
  const oneCommand = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    commandLock.withPermits(1)(effect);
  /**
   * A command that decides which pairings stand: none is confirmed meanwhile, and one in flight
   * settles first. The gate comes before the command lock, so other commands never queue behind
   * that wait (a confirm takes only the gate).
   */
  const settledPairings = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    pairingGate.withPermits(PAIRING_CONFIRMS)(oneCommand(effect));
  const scope = yield* Effect.scope;
  // The follower going away leaves no listener forwarding behind it: its loops end (a forward
  // under way lands first: it cannot be interrupted), then every listener it knows of is told to
  // refuse, one a reload left forwarding included.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* FiberMap.clear(loops);
      const known = new Set([
        ...(yield* Ref.get(document)).machines.map((machine) => machine.instanceId),
        ...(yield* Ref.get(pairedNames)).keys(),
        ...(yield* Ref.get(routes)).keys(),
      ]);
      for (const instanceId of known) {
        yield* call(() => native.setForwarding(instanceId, false)).pipe(Effect.ignore);
      }
    }),
  );
  const seedLock = yield* Semaphore.make(1);
  const startLock = yield* Semaphore.make(1);
  /** Whether the linked Mesh Core has the forwarded dial, once a started node has said. */
  let forwardedDial: boolean | undefined;
  /** Why the node did not start, if it has not. */
  let startFailure: string | undefined;
  /**
   * Whether the stored machines are seeded. Until they are, nothing follows a machine: one the
   * user switched off must never be learned as if new (a locked phone's cold start, say).
   */
  let seeded = false;

  const backoff = Schedule.exponential(Duration.millis(initialBackoffMs)).pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.millis(maxBackoffMs))),
    ),
  );

  const warned = new Map<string, number>();
  /** A warning that repeats (a locked phone, a node that will not start) is logged once a minute. */
  const warnRarely = (message: string, detail: unknown) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        if (now - (warned.get(message) ?? -Infinity) < 60_000) return Effect.void;
        warned.set(message, now);
        return Effect.logWarning(message, detail);
      }),
    );

  /** `claim`: the environment claimed and when the claim was seen, if it is a claim. */
  const pend = (
    machine: PendingMachine,
    claim?: { readonly environmentId: EnvironmentId; readonly seen: number },
  ) =>
    Effect.sync(() => {
      // The claim's first moment is kept while it stands, however often it is made again; one
      // for another environment is a new claim.
      if (claim === undefined) return;
      if (claimedAt.get(machine.instanceId)?.environmentId === claim.environmentId) return;
      claimedAt.set(machine.instanceId, { environmentId: claim.environmentId, at: claim.seen });
    }).pipe(
      Effect.andThen(
        SubscriptionRef.update(pending, (all) => new Map(all).set(machine.instanceId, machine)),
      ),
    );
  const unpend = (instanceId: string) =>
    Effect.sync(() => claimedAt.delete(instanceId)).pipe(
      Effect.andThen(
        SubscriptionRef.update(pending, (all) => {
          if (!all.has(instanceId)) return all;
          const next = new Map(all);
          next.delete(instanceId);
          return next;
        }),
      ),
    );

  const toggle = (ref: Ref.Ref<ReadonlySet<string>>, instanceId: string, member: boolean) =>
    Ref.update(ref, (all) => {
      const next = new Set(all);
      if (member) next.add(instanceId);
      else next.delete(instanceId);
      return next;
    });

  /**
   * Opens the node if it is not (start is idempotent), and learns what its Mesh Core can do. One
   * at a time: callers at the same moment share one start.
   */
  const ensureStarted = startLock.withPermits(1)(
    Effect.gen(function* () {
      if (forwardedDial === undefined) {
        const started = yield* call(() => native.start()).pipe(Effect.result);
        if (started._tag === "Success") {
          openedAt = yield* Clock.currentTimeMillis;
          // Open again: a later failure to start is no reopen's.
          reopening = false;
          forwardedDial = started.success.forwardedDial;
          startFailure = undefined;
          // Opened by a command too: what was left unfinished is settled now, apart.
          yield* settleLater;
        } else {
          startFailure = started.failure.code;
          yield* warnRarely("Could not start the Mesh node", { code: startFailure });
        }
      }
      return forwardedDial;
    }),
  );

  /** When the open node opened: one that closes soon after keeps the backoff growing. */
  let openedAt = 0;
  /** The first pause of a reopen's retry: longer each time a node closes soon after it opened. */
  let reopenPauseMs = initialBackoffMs;
  /** Set when an open node was found closed: the next retry is a reopen, and starts from its pause. */
  let reopening = false;

  /**
   * Starts the node, retrying with backoff while in the foreground, unless the failure is final. A
   * reopen starts from its own pause; a start that never opened, from the first.
   */
  const retryStart: Effect.Effect<void> = Effect.gen(function* () {
    let pauseMs = reopening ? reopenPauseMs : initialBackoffMs;
    reopening = false;
    do {
      yield* Effect.sleep(Duration.millis(pauseMs));
      pauseMs = Math.min(pauseMs * 2, maxBackoffMs);
      // The next foreground starts it again; a retry never runs in the background.
      if (!(yield* Ref.get(foreground))) return;
    } while ((yield* ensureStarted) === undefined && !START_FINAL.has(startFailure ?? ""));
    if (forwardedDial !== undefined) yield* followAll.pipe(Effect.andThen(settleLater));
  });
  /** The one fiber that retries a start; machine loops wait on it, never starting the node. */
  const keepStarting = FiberHandle.run(starting, retryStart, { onlyIfMissing: true });

  const startNode = Effect.gen(function* () {
    // Never in the background: a command before the first foreground starts nothing.
    if (!(yield* Ref.get(foreground))) return;
    if ((yield* ensureStarted) !== undefined || START_FINAL.has(startFailure ?? "")) return;
    yield* keepStarting;
  });

  const routeOf = (instanceId: string) =>
    Ref.get(routes).pipe(Effect.map((all) => all.get(instanceId) ?? EMPTY_ROUTE));
  /** One change at a time, so `denied` is always published from the newest routes. */
  const routeLock = Semaphore.makeUnsafe(1);
  const setRoute = (instanceId: string, change: (route: MachineRoute) => MachineRoute) =>
    routeLock.withPermits(1)(
      Effect.uninterruptible(
        Ref.updateAndGet(routes, (all) =>
          new Map(all).set(instanceId, change(all.get(instanceId) ?? EMPTY_ROUTE)),
        ).pipe(
          Effect.flatMap((all) => {
            const now = [...all].filter(([, route]) => route.verdict?._tag === "denied");
            return SubscriptionRef.updateSome(denied, (before) =>
              before.size === now.length && now.every(([id]) => before.has(id))
                ? Option.none()
                : Option.some(new Set(now.map(([id]) => id))),
            );
          }),
        ),
      ),
    );

  /**
   * The whole snapshot: every stored machine and retired binding, and `also`; `withoutVerdictOf`
   * names a machine whose verdict is left out.
   */
  const snapshotOf = Effect.fnUntraced(function* (
    also: ReadonlyArray<RetiredBinding> = [],
    withoutVerdictOf?: string,
  ) {
    const current = yield* Ref.get(document);
    const all = yield* Ref.get(routes);
    return [
      ...current.machines.map((machine) => {
        const route = all.get(machine.instanceId) ?? EMPTY_ROUTE;
        return machineRegistration(
          machine,
          machine.instanceId === withoutVerdictOf ? { ...route, verdict: null } : route,
        );
      }),
      ...[...current.retired, ...also].map(retiredRegistration),
    ];
  });

  /**
   * Applies the whole snapshot: every stored machine and retired binding, nothing else. Never cut
   * short once begun: a removal the registry has started deletes the entry before the data.
   */
  const applyHeld = Effect.gen(function* () {
    yield* registry.reconcilePlatform(yield* snapshotOf());
    for (const environmentId of pendingOff) yield* switchOffInRegistry(environmentId);
    yield* settleRemovals;
  });
  const apply = applyLock.withPermits(1)(applyHeld.pipe(Effect.uninterruptible));

  /**
   * A removal that has gone through (or an environment a machine holds again) leaves the stored
   * record, and frees its environment for a machine waiting to claim it. A save that fails is
   * tried again at the next apply.
   */
  const settleRemovals: Effect.Effect<void> = Effect.gen(function* () {
    const done: EnvironmentId[] = [];
    for (const environmentId of removing) {
      const gone = !(yield* registered(environmentId));
      if (gone || (yield* holderOf(environmentId)) !== undefined) done.push(environmentId);
    }
    if (done.length === 0) return;
    const saved = yield* saveDocument((current) =>
      withForgetting(
        current,
        forgettingOf(current).filter((binding) => !done.includes(binding.environmentId)),
      ),
    ).pipe(Effect.result);
    if (saved._tag === "Failure") {
      return yield* warnRarely("Could not save a finished Mesh removal", saved.failure);
    }
    for (const environmentId of done) removing.delete(environmentId);
    // Apart: `apply` runs inside loops and commands, and following takes the loop lock.
    yield* Effect.forkIn(releaseClaims, scope);
  });

  /** The registry's switch off; one it cannot take yet (not installed) is tried at the next apply. */
  const switchOffInRegistry = (environmentId: EnvironmentId) =>
    registry.setEnabled(environmentId, false).pipe(
      Effect.matchEffect({
        onFailure: () => Effect.sync(() => pendingOff.add(environmentId)),
        onSuccess: () => Effect.sync(() => pendingOff.delete(environmentId)),
      }),
    );

  const machineFor = (instanceId: string) =>
    Ref.get(document).pipe(
      Effect.map((current) =>
        current.machines.find((machine) => machine.instanceId === instanceId),
      ),
    );

  const holderOf = (environmentId: EnvironmentId) =>
    Ref.get(document).pipe(
      Effect.map((current) =>
        current.machines.find((machine) => machine.environmentId === environmentId),
      ),
    );

  const suspend = (environmentId: EnvironmentId, suspended: boolean) =>
    registry.setPlatformSuspended(environmentId, suspended).pipe(Effect.ignore);

  const saveLock = yield* Semaphore.make(1);
  /** Saved and published in one step, in order, that an interruption cannot split. */
  const saveDocument = (transform: (current: MeshMachinesDocument) => MeshMachinesDocument) =>
    saveLock.withPermits(1)(
      store.update(transform).pipe(Effect.tap(setDocument), Effect.uninterruptible),
    );

  /** Saved, then applied, as one step: an interruption never leaves the registry behind the store. */
  const saveAndApply = (transform: (current: MeshMachinesDocument) => MeshMachinesDocument) =>
    saveDocument(transform).pipe(Effect.andThen(apply), Effect.uninterruptible);

  /**
   * The registration is suspended (offline), then the listener refuses: the entry is never
   * connectable while its listener refuses.
   */
  const stopForwarding = (machine: StoredMachine) =>
    // One step, under the machine's lock: an interruption never leaves it marked stopped while
    // its listener still forwards, and a turn ending its suspension never lands in between.
    exclusive(machine.instanceId)(
      markStopped(machine).pipe(
        Effect.andThen(
          call(() => native.setForwarding(machine.instanceId, false)).pipe(Effect.ignore),
        ),
        Effect.uninterruptible,
      ),
    );

  /** Counted, no longer live, and suspended; the listener is left as it is. */
  const markStopped = Effect.fnUntraced(function* (machine: StoredMachine) {
    stops.set(machine.instanceId, (stops.get(machine.instanceId) ?? 0) + 1);
    yield* toggle(live, machine.instanceId, false);
    yield* suspend(machine.environmentId, true);
  });

  /** Binds the machine's listener if it has no port; true once it has one. */
  const ensureBound = Effect.fnUntraced(function* (instanceId: string) {
    if ((yield* routeOf(instanceId)).port > 0) return true;
    return yield* rebind(instanceId);
  });

  const rebind = Effect.fn("mobile.mesh.rebind")(function* (instanceId: string) {
    const listener = yield* call(() => native.bind(instanceId)).pipe(Effect.option);
    const port = Option.match(listener, { onNone: () => 0, onSome: (bound) => bound.port });
    yield* setRoute(instanceId, (route) => ({ ...route, port }));
    if (port === 0) yield* warnRarely("Could not bind a Mesh listener", { instanceId });
    return port > 0;
  });

  /**
   * Reads the machine's descriptor (through `exchange()`, so a refusing listener does not matter)
   * and stores its binding. A new machine is learned; a machine whose environment id changed keeps
   * its earlier binding, retired and suspended until the user acknowledges it; a machine whose
   * earlier environment came back takes it over again. Two machines never share an environment id.
   */
  const learn = Effect.fn("mobile.mesh.learnMachine")(function* (instanceId: string, name: string) {
    // Kept as it answered, whatever the answer says or becomes; that moment is also when a claim
    // it makes was seen, however long saving it takes.
    const answer = yield* exchange(instanceId, () => native.descriptor(instanceId));
    const seen = answeredAt.get(instanceId) ?? moment;
    // No descriptor endpoint at all: a Noli older than 0.2, which never forwards (section 6).
    if (answer.status === 404) return "older" as const;
    const descriptor = readDescriptor(answer);
    if (Option.isNone(descriptor)) return false;
    const { environmentId } = descriptor.value;
    const label = descriptor.value.label || name;
    const current = yield* Ref.get(document);
    const known = current.machines.find((machine) => machine.instanceId === instanceId);
    if (known !== undefined && known.environmentId === environmentId) {
      if (known.label !== label) {
        // Only the name is stale: a save that fails keeps the binding current all the same.
        yield* saveAndApply((latest) => ({
          ...latest,
          machines: latest.machines.map((machine) =>
            machine.instanceId === instanceId ? { ...machine, label } : machine,
          ),
        })).pipe(
          Effect.catch((error) => warnRarely("Could not save a Mesh machine's new name", error)),
        );
      }
      return true;
    }
    if (known === undefined && (yield* routeOf(instanceId)).verdict?._tag === "denied") {
      // It answered: a refusal from before it was learned is over.
      yield* setRoute(instanceId, (route) => ({ ...route, verdict: null }));
    }
    if (known !== undefined) {
      // The live binding is retired: it must never connect again, and a seed's suspension does
      // not reach an entry that already exists, so it is suspended before it changes.
      yield* stopForwarding(known);
      yield* setRoute(instanceId, (route) => ({ ...route, token: "", verdict: null }));
    }
    yield* ensureBound(instanceId);
    // Checked in the save itself, so two reads that end together cannot both claim it.
    let claimed = false;
    let moved = false;
    let holder: StoredMachine | undefined;
    yield* saveAndApply((latest) => {
      holder = latest.machines.find(
        (machine) => machine.instanceId !== instanceId && machine.environmentId === environmentId,
      );
      if (
        holder !== undefined ||
        forgettingOf(latest).some((binding) => binding.environmentId === environmentId)
      ) {
        claimed = true;
        return latest;
      }
      const previous = latest.machines.find((machine) => machine.instanceId === instanceId);
      moved = previous !== undefined && previous.environmentId !== environmentId;
      // A retired binding the user switched off stays off when a machine takes it over.
      const switchedOn =
        latest.retired.find((binding) => binding.environmentId === environmentId)?.enabled ?? true;
      // An environment that comes back (here, or under a machine paired again with a new
      // identity) is taken over by the live machine: its data stays, and it is never held twice.
      const retired = latest.retired.filter((binding) => binding.environmentId !== environmentId);
      return {
        ...latest,
        machines: [
          ...latest.machines.filter((machine) => machine.instanceId !== instanceId),
          // Off if either says so: the machine's own switch, or the retired binding's it takes over.
          { instanceId, environmentId, label, enabled: (previous?.enabled ?? true) && switchedOn },
        ],
        retired:
          previous !== undefined && previous.environmentId !== environmentId
            ? [
                ...retired,
                {
                  instanceId,
                  environmentId: previous.environmentId,
                  label: previous.label,
                  ...(previous.enabled ? {} : { enabled: false }),
                },
              ]
            : retired,
      };
    });
    if (claimed) {
      yield* Effect.logWarning("Two paired machines report one environment id", { instanceId });
      // A stored machine is not offered a hand-over: it has a registration of its own.
      if (known !== undefined) return "claimed";
      yield* pend(
        {
          instanceId,
          name: label,
          reason: "waiting",
          ...(holder === undefined
            ? {}
            : {
                holder: {
                  instanceId: holder.instanceId,
                  environmentId: holder.environmentId,
                  label: holder.label,
                },
              }),
        },
        { environmentId, seen },
      );
      return "claimed";
    }
    // Moved: its earlier environment is retired now, so a machine waiting for it is followed
    // again at once. Apart, as `settleRemovals` does: following takes the loop lock.
    if (moved) yield* Effect.forkIn(releaseClaims, scope);
    yield* unpend(instanceId);
    // Read and switched under the apply lock, as a switch-on is: one that lands meanwhile is
    // never undone by a switch-off read before it.
    yield* applyLock.withPermits(1)(
      Effect.gen(function* () {
        const learned = yield* machineFor(instanceId);
        if (learned !== undefined && !learned.enabled) {
          yield* switchOffInRegistry(learned.environmentId);
        } else if (learned !== undefined) {
          pendingOff.delete(learned.environmentId);
        }
      }),
    );
    return true;
  });

  /**
   * Whether the registry holds the machine's own registration for its environment. An install the
   * registry could not finish leaves the previous entry, which may be a retired binding: nothing
   * is resumed on it.
   */
  const installed = (machine: StoredMachine) =>
    SubscriptionRef.get(registry.entries).pipe(
      Effect.map((all) => {
        const entry = all.get(machine.environmentId);
        return (
          entry?.target._tag === "BearerConnectionTarget" &&
          entry.target.connectionId === meshConnectionId(machine.instanceId)
        );
      }),
    );

  /** As `installed`, after one more apply if needed: an identical snapshot tries the install again. */
  const ensureInstalled = Effect.fnUntraced(function* (machine: StoredMachine) {
    if (yield* installed(machine)) return true;
    yield* apply;
    return yield* installed(machine);
  });

  /**
   * Clears a verdict the connection reached itself (an incompatible configuration, say). It
   * outlives the follower's registrations, which keep one address, so only this lifts it; one of
   * the follower's own is left to its registration. Under the apply lock, so neither overtakes.
   */
  const clearConnectionVerdict = (machine: StoredMachine) =>
    applyLock.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* routeOf(machine.instanceId)).verdict !== null) return;
        const entry = (yield* SubscriptionRef.get(registry.entries)).get(machine.environmentId);
        if (entry?.unsupportedReason === undefined || !(yield* installed(machine))) return;
        yield* registry.setCompatibility(machine.environmentId, null).pipe(Effect.ignore);
      }),
    );

  /** Records a verdict: the machine stays registered and blocked, which alone keeps it disconnected. */
  const settle = Effect.fn("mobile.mesh.settle")(function* (
    machine: StoredMachine,
    verdict: Verdict,
  ) {
    // Suspended and refusing, in one step, before the verdict: never connectable while its
    // listener refuses, and still suspended if the verdict is cleared later.
    yield* stopForwarding(machine);
    // In one hold of the apply lock: a verdict the connection reached itself outlives a
    // registration's, and the registry skips a snapshot it has applied, so another reason shown is
    // cleared and a snapshot without the verdict applied before the machine's. Suspended already.
    yield* applyLock.withPermits(1)(
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(registry.entries)).get(machine.environmentId);
        const before = yield* routeOf(machine.instanceId);
        // Left alone only when it shows this machine's own verdict already, reason and skew: one
        // the connection reached itself can read the same, and still outlives the registration's.
        const shows = (unsupported: ReturnType<typeof machineRegistration>["unsupported"]) =>
          unsupported !== undefined &&
          entry?.unsupportedReason === unsupported.reason &&
          JSON.stringify(entry.versionSkew) === JSON.stringify(unsupported.versionSkew);
        const ours =
          before.verdict !== null &&
          shows(machineRegistration(machine, before).unsupported) &&
          shows(machineRegistration(machine, { ...before, verdict }).unsupported);
        if (entry?.unsupportedReason !== undefined && !ours) {
          yield* registry.setCompatibility(machine.environmentId, null).pipe(Effect.ignore);
          yield* registry.reconcilePlatform(yield* snapshotOf([], machine.instanceId));
        }
        yield* setRoute(machine.instanceId, (route) => ({ ...route, verdict }));
        yield* applyHeld;
      }).pipe(Effect.uninterruptible),
    );
    // An install the registry could not finish is tried again apart, without asking the machine.
    if (!(yield* installed(machine))) yield* Effect.forkIn(installVerdict(machine), scope);
    // Recorded here, while the turn is still under way: a lost guard in between restarts nothing.
    yield* toggle(settled, machine.instanceId, true);
    return { _tag: "settled" } satisfies Step as Step;
  });

  /**
   * Registers listed removals again, suspended, and marks those the registry took as being
   * removed, in one hold of the apply lock: no snapshot in between removes one unmarked. Only
   * those the record still lists; answers which removals began (marked, or finished meanwhile).
   */
  const reattach = (bindings: ReadonlyArray<RetiredBinding>) =>
    applyLock.withPermits(1)(
      Effect.gen(function* () {
        const listed = forgettingOf(yield* Ref.get(document));
        const still = bindings.filter((binding) =>
          listed.some(
            (other) =>
              other.environmentId === binding.environmentId &&
              other.instanceId === binding.instanceId,
          ),
        );
        // One the record no longer lists finished meanwhile: begun, and nothing to register.
        const begun = new Set(
          bindings
            .filter((binding) => !still.includes(binding))
            .map((binding) => binding.environmentId),
        );
        if (still.length === 0) return begun;
        yield* registry.reconcilePlatform(yield* snapshotOf(still));
        for (const binding of still) {
          if (!(yield* registered(binding.environmentId))) continue;
          removing.add(binding.environmentId);
          begun.add(binding.environmentId);
        }
        return begun;
      }).pipe(Effect.uninterruptible),
    );

  /** Applies the snapshot until the registry holds the machine's own registration, a few times. */
  const installVerdict = (machine: StoredMachine) =>
    apply.pipe(
      Effect.andThen(installed(machine)),
      Effect.flatMap((done) => (done ? Effect.void : Effect.fail("not installed" as const))),
      Effect.retry({ times: 4, schedule: backoff }),
      Effect.catch(() =>
        warnRarely("The registry did not take a Mesh machine's verdict", {
          instanceId: machine.instanceId,
        }),
      ),
    );

  /**
   * No session now. A machine that forwards keeps forwarding through a transient failure, as its
   * listener does; otherwise its listener refuses and it is suspended until a fresh session.
   */
  const offline = Effect.fnUntraced(function* (machine: StoredMachine, transient: boolean) {
    readyIn.delete(machine.instanceId);
    if (transient && (yield* Ref.get(live)).has(machine.instanceId)) {
      return { _tag: "again", after: "backoff" } satisfies Step as Step;
    }
    yield* stopForwarding(machine);
    // Offline is not refused: an earlier verdict goes once the entry is suspended, so the
    // machine shows offline, as the error table has it, and still connects nothing.
    if ((yield* routeOf(machine.instanceId)).verdict !== null) {
      yield* setRoute(machine.instanceId, (route) => ({ ...route, verdict: null }));
      yield* apply;
    }
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /**
   * The open node is found closed, by whichever path finds it first: it is no longer taken as
   * open, and how long it stayed open sets the next reopen's first pause. False if it was not.
   */
  const closedSinceOpen = Effect.gen(function* () {
    if (forwardedDial === undefined) return false;
    forwardedDial = undefined;
    const openFor = (yield* Clock.currentTimeMillis) - openedAt;
    reopenPauseMs =
      openFor < STABLE_OPEN_MS ? Math.min(reopenPauseMs * 2, maxBackoffMs) : initialBackoffMs;
    reopening = true;
    return true;
  });

  /** Mesh Core does not pair it now, or its node is not running: nothing until a status change. */
  const idle = Effect.fnUntraced(function* (instanceId: string, code?: string) {
    const machine = yield* machineFor(instanceId);
    if (machine !== undefined) yield* stopForwarding(machine);
    // A node that started once and has closed since (a crash, a lost handle) is opened again,
    // with backoff; its machines are followed once it has.
    if ((code === "not_started" || code === "handle") && (yield* closedSinceOpen)) {
      yield* keepStarting;
    }
    return { _tag: "idle" } satisfies Step as Step;
  });

  /**
   * A node that was open and has closed (a crash, a lost handle), as the status stream finds it:
   * opened again with backoff in the foreground, whether or not a machine's loop is running.
   */
  const onNodeClosed = Effect.gen(function* () {
    if (!(yield* closedSinceOpen)) return;
    if (yield* Ref.get(foreground)) yield* keepStarting;
  });

  const NODE_CLOSED = new Set(["not_started", "handle"]);
  const isNodeClosed = (error: MeshNativeCallError) => NODE_CLOSED.has(error.code);

  /** A call that needs the node: one that finds it closed opens it again and asks once more. */
  const callOpen = <A>(run: () => Promise<A>) =>
    call(run).pipe(
      Effect.catchIf(isNodeClosed, () =>
        Effect.gen(function* () {
          yield* closedSinceOpen;
          // A node that will not open says why, rather than failing the call again as closed.
          if ((yield* ensureStarted) === undefined) {
            return yield* new MeshNativeCallError({ code: startFailure ?? "internal" });
          }
          return yield* call(run);
        }),
      ),
    );

  const IDLE = new Set(["not_paired", "not_started", "handle", "state"]);

  const waitReady = (instanceId: string, now: bigint) => {
    const pending = waits.get(instanceId);
    if (pending !== undefined && pending.epoch === now) return pending.done;
    // One an earlier foreground left out still holds a lane: no second wait beside it. The
    // session's own dial is bounded, so it is asked straight away.
    if (pending !== undefined) return Promise.resolve();
    const done = native.waitReady(instanceId, 60_000).finally(() => {
      if (waits.get(instanceId)?.done === done) waits.delete(instanceId);
    });
    waits.set(instanceId, { epoch: now, done });
    return done;
  };

  /** Reads the descriptor again: null once the stored binding is current, else how the turn ends. */
  const verify = Effect.fnUntraced(function* (instanceId: string, name: string) {
    const learned = yield* learn(instanceId, name).pipe(
      Effect.catch((error) =>
        isNativeCallError(error) ? Effect.succeed(error.code) : Effect.succeed("store"),
      ),
    );
    // A 404 can be a route not mounted yet, or a proxy in front: asked once more before it counts.
    if (learned !== "older") olderOnce.delete(instanceId);
    if (learned === true) {
      yield* toggle(verified, instanceId, true);
      return null;
    }
    // No current binding, so no session. The descriptor read fails as a session would: a
    // machine that refused this phone is denied, one Mesh Core does not reach waits for status.
    const stored = yield* machineFor(instanceId);
    if (learned === "denied") {
      if (stored !== undefined) return yield* settle(stored, { _tag: "denied" });
      // Not learned yet: the denial is kept by instance, so a foreground does not ask again.
      yield* setRoute(instanceId, (route) => ({ ...route, verdict: { _tag: "denied" } }));
      yield* pend({ instanceId, name, reason: "denied" });
      yield* toggle(settled, instanceId, true);
      return { _tag: "settled" } satisfies Step as Step;
    }
    if (learned === "older" && stored === undefined && !olderOnce.has(instanceId)) {
      olderOnce.add(instanceId);
      return { _tag: "again", after: "backoff" } satisfies Step as Step;
    }
    // An older Noli: listed as such, and not asked again on a timer; Retry, after it is updated,
    // or the next foreground asks again.
    if (learned === "older" && stored === undefined) {
      olderOnce.delete(instanceId);
      // A denial from before is over: it answered.
      yield* setRoute(instanceId, (route) => ({ ...route, verdict: null }));
      yield* pend({ instanceId, name, reason: "older" });
      yield* toggle(settled, instanceId, true);
      return { _tag: "settled" } satisfies Step as Step;
    }
    // Overtaken, or from an earlier epoch: asked again, unless the app has left the foreground.
    if (learned === "cancelled") return { _tag: "again", after: "backoff" } satisfies Step as Step;
    // Another machine holds its environment: nothing more until Retry, the next foreground, or a
    // status that drops it.
    if (learned === "claimed") {
      // It answered: a refusal from before is over, and the claim is what it waits on now.
      if (stored === undefined) {
        yield* setRoute(instanceId, (route) => ({ ...route, verdict: null }));
      }
      yield* toggle(settled, instanceId, true);
      return yield* idle(instanceId);
    }
    if (typeof learned === "string" && IDLE.has(learned)) return yield* idle(instanceId, learned);
    if (stored !== undefined) return yield* offline(stored, true);
    readyIn.delete(instanceId);
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /** One turn: ready, bound, a current binding, a fresh session, then forwarding and the end of the suspension. */
  // Untraced, like the registry's own repeated path: a turn runs every refresh, per machine.
  const turn = Effect.fnUntraced(function* (instanceId: string, name: string) {
    if (forwardedDial === undefined) {
      if (START_FINAL.has(startFailure ?? "")) return yield* idle(instanceId);
      yield* keepStarting;
      // A start under way (the foreground's, say) holds the lock until it ends, either way: it
      // is waited for, a little, not a whole backoff.
      yield* startLock
        .withPermits(1)(Effect.void)
        .pipe(Effect.raceFirst(Effect.sleep(Duration.millis(initialBackoffMs))));
      if (forwardedDial === undefined) {
        if (START_FINAL.has(startFailure ?? "")) return yield* idle(instanceId);
        return { _tag: "again", after: "backoff" } satisfies Step as Step;
      }
    }
    // Waited for once per foreground (section 5.2), and again after the machine was unreachable.
    const now = yield* Ref.get(epoch);
    if (readyIn.get(instanceId) !== now) {
      const ready = yield* call(() => waitReady(instanceId, now)).pipe(
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(error.code)),
      );
      if (ready !== null && IDLE.has(ready)) return yield* idle(instanceId, ready);
      if (ready !== null) return { _tag: "again", after: "backoff" } satisfies Step as Step;
      readyIn.set(instanceId, now);
    }

    if (
      !(yield* Ref.get(verified)).has(instanceId) ||
      (yield* machineFor(instanceId)) === undefined
    ) {
      const unverified = yield* verify(instanceId, name);
      if (unverified !== null) return unverified;
    }
    const machine = yield* machineFor(instanceId);
    if (machine === undefined) return { _tag: "again", after: "backoff" } satisfies Step as Step;
    // Discovery can learn a machine the user switched off: it gets no session either.
    if (!machine.enabled) return yield* idle(instanceId);
    if (!(yield* ensureBound(instanceId))) return yield* offline(machine, false);

    const answer = yield* exchange(instanceId, () => native.session(instanceId, body)).pipe(
      Effect.map(readSessionAnswer),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (isNativeCallError(answer)) {
      if (answer.code === "denied") return yield* settle(machine, { _tag: "denied" });
      if (answer.code === "cancelled") {
        return { _tag: "again", after: "backoff" } satisfies Step as Step;
      }
      if (IDLE.has(answer.code)) return yield* idle(instanceId, answer.code);
      return yield* offline(machine, !WITHHELD.has(answer.code));
    }
    switch (answer._tag) {
      case "skew":
        return yield* settle(machine, {
          _tag: "skew",
          code: answer.code,
          serverVersion: answer.serverVersion,
        });
      case "refused":
      case "malformed":
        // No grant: the native transport may still have read a guard into an answer rejected
        // here, so the listener is told to refuse whatever it decided.
        return yield* offline(machine, false);
      case "granted":
        break;
    }
    // Checked after the answer, not before the session: a version skew or a denial says more than
    // this build's own limit, so it is the verdict shown.
    if (forwardedDial === false) return yield* settle(machine, { _tag: "noForwardedDial" });

    if ((yield* routeOf(instanceId)).token !== answer.token) {
      recheck.add(instanceId);
      // A new token, the first included, can mean the server was restarted or recreated under a
      // new environment since the descriptor was read: it is read again before the token is used.
      // Until then it forwards no more, whatever ends this turn: the listener would lead to a
      // server nobody has read.
      yield* toggle(verified, instanceId, false);
      yield* stopForwarding(machine);
      const unverified = yield* verify(instanceId, name);
      if (unverified !== null) return unverified;
      if ((yield* machineFor(instanceId))?.environmentId !== machine.environmentId) {
        // Moved: the retired binding stays suspended, and the next turn takes a fresh session.
        return { _tag: "again", after: "once" } satisfies Step as Step;
      }
    }
    const wasLive = (yield* Ref.get(live)).has(instanceId);
    // Suspended until the listener forwards: clearing a verdict must not let it connect early.
    if (!wasLive) yield* suspend(machine.environmentId, true);
    yield* setRoute(instanceId, (current) => ({ ...current, token: answer.token, verdict: null }));
    yield* apply;
    // The switch may have gone off while the session was out.
    if ((yield* machineFor(instanceId))?.enabled !== true) return yield* idle(instanceId);
    // Not installed as this machine's own registration: it does not forward, stays suspended, and
    // is asked again.
    if (!(yield* ensureInstalled(machine))) {
      return { _tag: "again", after: "backoff" } satisfies Step as Step;
    }
    // A restarted server is perhaps an updated one, and a retry asks again: what the connection
    // last found wrong with it is asked again.
    if (recheck.has(instanceId)) {
      yield* clearConnectionVerdict(machine);
      recheck.delete(instanceId);
    }
    const stopsBefore = stops.get(instanceId) ?? 0;
    const forwarding = yield* call(() => native.setForwarding(instanceId, true)).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.code)),
      // Waited for even when the turn is given up: the stop that follows then lands after it.
      Effect.uninterruptible,
    );
    if (forwarding === null) {
      // Marked live and resumed in one step, unless something stopped it meanwhile (a lost guard,
      // say): then it is suspended, refuses, and is asked again soon.
      const resumed = yield* exclusive(instanceId)(
        Effect.gen(function* () {
          if ((stops.get(instanceId) ?? 0) !== stopsBefore) return false;
          yield* toggle(live, instanceId, true);
          yield* suspend(machine.environmentId, false);
          return true;
        }).pipe(Effect.uninterruptible),
      );
      if (!resumed) {
        yield* call(() => native.setForwarding(instanceId, false)).pipe(Effect.ignore);
        return { _tag: "again", after: "backoff" } satisfies Step as Step;
      }
      return { _tag: "again", after: "refresh" } satisfies Step as Step;
    }
    if (forwarding === "unsupported") return yield* settle(machine, { _tag: "noForwardedDial" });
    yield* stopForwarding(machine);
    if (forwarding === "bind_failed" || forwarding === "state") {
      if (yield* rebind(instanceId)) {
        yield* apply;
        return { _tag: "again", after: "once" } satisfies Step as Step;
      }
    }
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /** A machine's loop while the app is in the foreground. */
  // Untraced: it runs for as long as the app is in the foreground.
  const follow = Effect.fnUntraced(function* (instanceId: string, name: string) {
    let backoffMs = initialBackoffMs;
    let once = false;
    const mark = {};
    const unmark = Effect.sync(() => {
      if (turning.get(instanceId) === mark) turning.delete(instanceId);
    });
    // A loop started just as the app left the foreground ends at its next turn.
    while (yield* Ref.get(foreground)) {
      turning.set(instanceId, mark);
      const step = yield* turn(instanceId, name).pipe(
        // Given up, whoever ends it (a command, a restart, a background): stopped, so the answer
        // it was waiting for, a grant with no shared version or a new token, say, is never read.
        Effect.onInterrupt(() =>
          machineFor(instanceId).pipe(
            Effect.flatMap((machine) =>
              machine === undefined ? Effect.void : stopForwarding(machine),
            ),
          ),
        ),
        Effect.ensuring(unmark),
      );
      if (step._tag === "settled") {
        yield* toggle(settled, instanceId, true);
        return;
      }
      if (step._tag === "idle") return;
      // Stopped after the turn made it live (a lost guard came late): asked again soon, not at
      // the next refresh. Read under the machine's lock, so a stop is seen here or ends the loop.
      const stopped = yield* exclusive(instanceId)(
        Effect.gen(function* () {
          return step.after === "refresh" && !(yield* Ref.get(live)).has(instanceId);
        }),
      );
      // A rebind, or a move to another environment, is asked again at once, once; again right
      // after, it waits its turn.
      const after = stopped
        ? "backoff"
        : step.after === "once"
          ? once
            ? "backoff"
            : "now"
          : step.after;
      once = step.after === "once";
      if (after === "refresh") {
        backoffMs = initialBackoffMs;
        yield* Effect.sleep(Duration.millis(refreshMs));
      } else if (after === "backoff") {
        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
      }
    }
  });

  /**
   * `restart` ends a loop already running and starts another; `retry` does too, and lifts a
   * verdict; `missing` leaves a running loop be.
   */
  const startLoop = Effect.fnUntraced(function* (
    instanceId: string,
    name: string,
    how: "restart" | "retry" | "missing" = "restart",
  ) {
    if (!seeded || !(yield* Ref.get(foreground)) || (yield* Ref.get(off))) return;
    if ((yield* Ref.get(held)).has(instanceId)) return;
    // A machine the user switched off is left alone: no sessions, and its listener refuses. One
    // being forgotten is never followed again.
    const stored = yield* machineFor(instanceId);
    if (stored?.enabled === false || stored?.forgetting === true) return;
    // Within a foreground, a verdict stands until the user asks again (Retry, or switching it on)
    // or an update the phone saw end retries it. A foreground asks a version skew again.
    if (how === "retry") {
      olderOnce.delete(instanceId);
      yield* toggle(settled, instanceId, false);
      recheck.add(instanceId);
    } else if ((yield* Ref.get(settled)).has(instanceId)) return;
    yield* loopLock.withPermits(1)(
      Effect.gen(function* () {
        // Checked under the lock: two at once (a status and a start, say) start one loop.
        if (how === "missing" && (yield* FiberMap.has(loops, instanceId))) return;
        yield* restartLoop(instanceId, name);
      }),
    );
  });

  /** Whether a loop may run for the machine now: what `startLoop` checks, a verdict aside. */
  const mayFollow = Effect.fnUntraced(function* (instanceId: string) {
    if (!seeded || !(yield* Ref.get(foreground)) || (yield* Ref.get(off))) return false;
    if ((yield* Ref.get(held)).has(instanceId)) return false;
    const stored = yield* machineFor(instanceId);
    return stored?.enabled !== false && stored?.forgetting !== true;
  });

  /**
   * How many commands hold each machine. Held while any does: one command letting go never ends
   * another's hold, which would follow the machine again mid-command.
   */
  const holds = new Map<string, number>();

  /**
   * Holds a machine for a command, under the loop lock so no loop starts between the two, and
   * recorded in `mine` in the same step, so only a hold taken is let go.
   */
  const hold = (instanceId: string, mine: Set<string>) =>
    loopLock.withPermits(1)(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (mine.has(instanceId)) return Effect.void;
          mine.add(instanceId);
          holds.set(instanceId, (holds.get(instanceId) ?? 0) + 1);
          return toggle(held, instanceId, true);
        }),
      ).pipe(Effect.andThen(FiberMap.remove(loops, instanceId))),
    );

  /**
   * Lets go of every hold a command took; a machine stays held while another command holds it.
   * Under the loop lock and in one step, as `hold` is, so the count and `held` never disagree.
   */
  const release = (mine: ReadonlySet<string>) =>
    mine.size === 0
      ? Effect.void
      : loopLock.withPermits(1)(
          Effect.uninterruptible(
            Effect.forEach(
              mine,
              (instanceId) =>
                Effect.suspend(() => {
                  const left = (holds.get(instanceId) ?? 0) - 1;
                  if (left > 0) {
                    holds.set(instanceId, left);
                    return Effect.void;
                  }
                  holds.delete(instanceId);
                  return toggle(held, instanceId, false);
                }),
              { discard: true },
            ),
          ),
        );

  const restartLoop = Effect.fnUntraced(function* (instanceId: string, name: string) {
    // A loop already running ends first (a turn under way stops itself): two turns never run
    // for one machine.
    yield* FiberMap.remove(loops, instanceId);
    // Checked again once it has ended: a command may have held the machine, or a verdict come.
    if (!(yield* mayFollow(instanceId)) || (yield* Ref.get(settled)).has(instanceId)) return;
    yield* FiberMap.run(
      loops,
      instanceId,
      follow(instanceId, name).pipe(
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError("A Mesh machine's loop failed", cause),
        ),
      ),
    );
  });

  const nameOf = Effect.fnUntraced(function* (instanceId: string) {
    const machine = yield* machineFor(instanceId);
    return machine?.label ?? (yield* Ref.get(pairedNames)).get(instanceId) ?? "";
  });

  /** Registers what was stored, suspended, with the user's switch, once it can be read. */
  const seedStored = Effect.fn("mobile.mesh.seed")(function* (attempts: number) {
    if (seeded) return;
    const stored = yield* store.read.pipe(Effect.retry({ times: attempts - 1, schedule: backoff }));
    yield* setDocument(stored);
    for (const machine of stored.machines) yield* rebind(machine.instanceId);
    // A Forget a kill cut short: registered again for a moment, so the registry knows it, and
    // the apply below, which leaves it out, removes it with its data.
    const forgetting = forgettingOf(stored);
    if (forgetting.length > 0) yield* reattach(forgetting);
    yield* apply;
    for (const binding of [...stored.machines, ...stored.retired]) {
      if (binding.enabled === false) yield* switchOffInRegistry(binding.environmentId);
    }
    seeded = true;
    // A node the foreground opened before the machines were read: what was left unfinished is
    // finished now, as it is when the node opens later.
    yield* settleLater;
    // Whatever read them first (a command, a status), every machine is followed from now.
    yield* followAll;
  });
  const seed = (attempts: number) => seedLock.withPermits(1)(seedStored(attempts));

  const unreadable = (error: MeshMachineStoreError) =>
    warnRarely("Could not read the stored Mesh machines", error).pipe(Effect.as(false));

  /** False while the stored machines cannot be read (a locked phone, say): asked again later. */
  const ensureSeeded = (attempts: number) =>
    Effect.suspend(() => (seeded ? Effect.void : seed(attempts))).pipe(
      Effect.as(true),
      Effect.catch(unreadable),
    );

  /**
   * As `ensureSeeded(1)`, but never waiting behind a read under way (startup's, retried over
   * seconds): events behind it wait for nothing, and that read follows every machine itself.
   */
  const seededForEvent = Effect.suspend(() =>
    seeded
      ? Effect.succeed(true)
      : seedLock
          .withPermitsIfAvailable(1)(seedStored(1))
          .pipe(Effect.map(Option.isSome), Effect.catch(unreadable)),
  );

  /** Follows every machine stored or paired that has no loop and no verdict. */
  const followAll: Effect.Effect<void> = Effect.gen(function* () {
    const current = yield* Ref.get(document);
    const done = yield* Ref.get(settled);
    // A machine status says Mesh Core no longer pairs waits for status to bring it back.
    const away = yield* Ref.get(absent);
    const ids = new Set([
      ...current.machines.map((machine) => machine.instanceId),
      ...(yield* Ref.get(pairedNames)).keys(),
    ]);
    for (const instanceId of ids) {
      if (done.has(instanceId) || away.has(instanceId)) continue;
      if (yield* FiberMap.has(loops, instanceId)) continue;
      yield* startLoop(instanceId, yield* nameOf(instanceId), "missing");
    }
  });

  /** Whether a lifecycle report is newer than every one handled; records it if so. */
  const fresh = (event: MeshLifecycle) =>
    Ref.modify(epoch, (last) => {
      const next = BigInt(event.epoch);
      return next > last ? [true, next] : [false, last];
    });

  const onForeground = Effect.fn("mobile.mesh.onForeground")(function* (event: MeshLifecycle) {
    // A foreground with no background before it (one the native side did not report) still
    // ended every grant: what the follower had is let go first.
    if (yield* Ref.get(foreground)) yield* onBackground;
    yield* Ref.set(foreground, true);
    // A version skew is asked again (the machine may have been updated); a denial and this
    // build's missing forwarded dial are final until the user acts.
    const all = yield* Ref.get(routes);
    yield* Ref.update(
      settled,
      (done) =>
        new Set(
          [...done].filter((instanceId) => {
            const verdict = all.get(instanceId)?.verdict;
            return verdict?._tag === "denied" || verdict?._tag === "noForwardedDial";
          }),
        ),
    );
    yield* Ref.set(verified, new Set());
    olderOnce.clear();
    for (const listener of event.listeners) {
      yield* setRoute(listener.instanceId, (route) => ({ ...route, port: listener.port }));
    }
    // Apart: a slow start must not hold up the events behind it (a background, a denial). The
    // machines are followed once it has ended; at once if the node is open already.
    yield* Effect.forkIn(
      startNode.pipe(Effect.andThen(followAll), Effect.andThen(settleLater)),
      scope,
    );
    if (!(yield* seededForEvent)) return;
    yield* apply;
    if (forwardedDial !== undefined) yield* followAll;
  });

  const onBackground = Effect.gen(function* () {
    yield* Ref.set(foreground, false);
    yield* FiberHandle.clear(starting);
    yield* FiberMap.clear(loops);
    // The native background already made every listener refuse and closed its connections.
    yield* Ref.set(live, new Set());
    const current = yield* Ref.get(document);
    for (const machine of current.machines) yield* suspend(machine.environmentId, true);
  });

  const onLifecycle = Effect.fn("mobile.mesh.onLifecycle")(function* (event: MeshLifecycle) {
    const first = (yield* Ref.get(epoch)) === -1n;
    if (!(yield* fresh(event))) return;
    // Listeners outlive a JavaScript reload, and may still forward: each is told to refuse first,
    // whether or not the stored machines can be read, until a fresh session here says otherwise.
    if (first) {
      for (const listener of event.listeners) {
        yield* call(() => native.setForwarding(listener.instanceId, false)).pipe(Effect.ignore);
      }
    }
    if (event.phase === "foreground") yield* onForeground(event);
    else yield* onBackground;
  });

  const onMachineChanged = Effect.fn("mobile.mesh.onMachineChanged")(function* (
    event: MachineEvent,
  ) {
    // Its port is gone whatever holds it: the next turn binds the listener again before a session.
    // A stored machine is suspended first, so no snapshot ever shows it live on the placeholder.
    if (event.reason === "unbound") {
      const bound = yield* machineFor(event.instanceId);
      if (bound !== undefined) yield* exclusive(event.instanceId)(markStopped(bound));
      yield* setRoute(event.instanceId, (route) => ({ ...route, port: 0 }));
    }
    // A machine a command holds is left to it: no event settles or restarts it. A lost guard or
    // a denial still suspends it, as its listener refuses already and nothing else would.
    if ((yield* Ref.get(held)).has(event.instanceId)) {
      if (event.reason === "guard_lost" || event.reason === "denied") {
        const machine = yield* machineFor(event.instanceId);
        if (machine !== undefined) yield* exclusive(event.instanceId)(markStopped(machine));
      }
      return;
    }
    const machine = yield* machineFor(event.instanceId);
    if (machine === undefined) {
      // Not learned yet: no registration to suspend, but its listener is bound again all the same.
      if (event.reason !== "unbound") return;
      yield* FiberMap.remove(loops, event.instanceId);
      yield* rebind(event.instanceId);
      yield* startLoop(event.instanceId, yield* nameOf(event.instanceId));
      return;
    }
    if (event.reason === "guard_lost") {
      // A session answer without the guard; its listener refuses now. A late one for a machine
      // already given its verdict changes nothing.
      if ((yield* Ref.get(settled)).has(event.instanceId)) return;
      // Suspended only: the listener refuses already, and a late event must not refuse a grant
      // that came after it. A turn under way asked that session, so its answer decides.
      const underway = yield* exclusive(event.instanceId)(
        Effect.gen(function* () {
          const asked = turning.has(event.instanceId);
          yield* markStopped(machine);
          return asked;
        }),
      );
      if (!underway) yield* startLoop(event.instanceId, machine.label);
      return;
    }
    // Its loop ends first: no turn still out acts on what the transport has just undone. It is
    // looked up again after: that loop may have moved it to another environment.
    yield* FiberMap.remove(loops, event.instanceId);
    const current = yield* machineFor(event.instanceId);
    if (current === undefined || (yield* Ref.get(held)).has(event.instanceId)) return;
    if (event.reason === "denied") {
      // Suspended and refusing at once, then confirmed by one session (the module's contract): an
      // event from before a Forget and a new pairing costs a session, never a working machine.
      // The session's own denial is the verdict, and it stands.
      yield* stopForwarding(current);
      yield* startLoop(event.instanceId, current.label);
      return;
    }
    // Unbound: the listener refuses on port 0. Suspend, bind it again, then let a fresh session decide.
    yield* stopForwarding(current);
    yield* rebind(event.instanceId);
    yield* apply;
    yield* startLoop(event.instanceId, current.label);
  });

  const onPairedMachines = Effect.fnUntraced(function* (paired: ReadonlyArray<PairedMachine>) {
    const before = yield* Ref.get(pairedNames);
    yield* Ref.set(
      pairedNames,
      new Map(paired.map((machine) => [machine.instanceId, machine.name])),
    );
    const present = new Set(paired.map((machine) => machine.instanceId));
    const holding = yield* Ref.get(held);
    const stored = (yield* Ref.get(document)).machines.map((machine) => machine.instanceId);
    let cleared = false;
    for (const instanceId of new Set([...before.keys(), ...stored])) {
      if (present.has(instanceId) || holding.has(instanceId)) continue;
      // Forgotten or reset in Mesh Core: paired again, it starts clean. Stored, it is suspended
      // below before the cleared verdict is applied.
      yield* FiberMap.remove(loops, instanceId);
      yield* toggle(settled, instanceId, false);
      yield* toggle(verified, instanceId, false);
      readyIn.delete(instanceId);
      olderOnce.delete(instanceId);
      yield* unpend(instanceId);
      cleared ||= (yield* routeOf(instanceId)).verdict !== null;
      yield* setRoute(instanceId, (route) => ({ ...route, verdict: null }));
    }
    // Whatever status lists is paired, stored or not: one paired again is followed again.
    for (const instanceId of present) yield* toggle(absent, instanceId, false);
    if (!(yield* seededForEvent)) return;
    // A stored machine Mesh Core no longer pairs keeps its binding, suspended, until Forget. It is
    // suspended once, as it leaves, not again at every status; one a command holds is left to it.
    const alreadyAbsent = yield* Ref.get(absent);
    for (const machine of (yield* Ref.get(document)).machines) {
      if (present.has(machine.instanceId) || holding.has(machine.instanceId)) continue;
      if (alreadyAbsent.has(machine.instanceId)) continue;
      yield* FiberMap.remove(loops, machine.instanceId);
      yield* stopForwarding(machine);
      yield* toggle(absent, machine.instanceId, true);
    }
    if (cleared) yield* apply;
    // A status means the node is open, even one that would not start before (Settings may have
    // repaired it since): what it can do is learned now, not at the next foreground.
    if (forwardedDial === undefined) {
      if (!(yield* Ref.get(foreground))) return;
      startFailure = undefined;
      yield* Effect.forkIn(
        ensureStarted.pipe(Effect.andThen(followAll), Effect.andThen(settleLater)),
        scope,
      );
      return;
    }
    yield* followAll;
  });

  type Event =
    | { readonly _tag: "lifecycle"; readonly event: MeshLifecycle }
    | { readonly _tag: "machine"; readonly event: MachineEvent }
    | {
        readonly _tag: "paired";
        readonly machines: ReadonlyArray<PairedMachine>;
        readonly enabled: boolean;
      }
    | { readonly _tag: "closed" };

  // Subscribed before the current lifecycle is read, and read into the same queue: no transition
  // falls between the two, and a stale report is dropped by its epoch.
  const events = Stream.callback<Event>((queue) =>
    Effect.gen(function* () {
      const offer = (event: Event) => Queue.offerUnsafe(queue, event);
      yield* Effect.acquireRelease(
        Effect.sync(() => [
          native.onLifecycle((event) => {
            const reported = BigInt(event.epoch);
            if (reported > reportedEpoch) reportedEpoch = reported;
            offer({ _tag: "lifecycle", event });
          }),
          // A denial is the machine answering as itself, kept as it is reported, before the
          // events ahead of it are handled.
          native.onMachineChanged((event) => {
            if (event.reason === "denied") noteAnswer(event.instanceId);
            offer({ _tag: "machine", event });
          }),
          native.onPairedMachines(
            (machines, enabled) => offer({ _tag: "paired", machines, enabled }),
            () => offer({ _tag: "closed" }),
          ),
        ]),
        (stops) => Effect.sync(() => stops.forEach((stop) => stop())),
      );
      // Read again after a failure: without it, nothing would follow until the next transition.
      yield* call(() => native.lifecycle()).pipe(
        Effect.retry({ times: 8, schedule: backoff }),
        Effect.tap((event) => Effect.sync(() => offer({ _tag: "lifecycle", event }))),
        Effect.tapError((error) => Effect.logWarning("Could not read the app's lifecycle", error)),
        Effect.ignore,
        Effect.forkScoped,
      );
    }),
  );

  const handle = (event: Event) => {
    switch (event._tag) {
      case "lifecycle":
        return onLifecycle(event.event);
      case "machine":
        return onMachineChanged(event.event);
      case "paired":
        return offAtLaunch(event.enabled).pipe(Effect.andThen(onPairedMachines(event.machines)));
      case "closed":
        return onNodeClosed;
    }
  };

  const startup = Effect.gen(function* () {
    // Events first, so a listener a reload left forwarding is told to refuse at once, even while
    // the stored machines cannot be read. Seeding runs alongside: whatever needs the machines
    // waits for it. The node opens at the first foreground, never in a cold start in the background.
    yield* Stream.runForEach(events, (event) =>
      handle(event).pipe(
        // One event's failure is logged; the follower goes on with the next.
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logError("A Mesh event could not be handled", cause),
        ),
      ),
    ).pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError("The Mesh route follower stopped", cause),
      ),
      Effect.forkScoped,
    );
    // From what was stored: cached threads show as soon as it is read.
    yield* ensureSeeded(3);
  });
  yield* startup.pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("The Mesh route follower did not start", cause),
    ),
    Effect.forkScoped,
  );

  /** Commands act on the stored machines, never on an empty list read before them. */
  const requireSeeded = seed(1);

  /** Paired again, a machine starts clean: no verdict, no token, nothing settled or verified. */
  const startsClean = Effect.fnUntraced(function* (instanceId: string) {
    yield* setRoute(instanceId, (route) => ({ ...route, token: "", verdict: null }));
    yield* toggle(settled, instanceId, false);
    yield* toggle(verified, instanceId, false);
    yield* toggle(absent, instanceId, false);
    waits.delete(instanceId);
    readyIn.delete(instanceId);
    recheck.delete(instanceId);
    olderOnce.delete(instanceId);
    yield* unpend(instanceId);
    // Claims that named it as holder name nobody now: no hand-over is offered for them.
    yield* SubscriptionRef.update(pending, (all) => {
      let next: Map<string, PendingMachine> | undefined;
      for (const [claimant, machine] of all) {
        if (machine.holder?.instanceId !== instanceId) continue;
        next ??= new Map(all);
        const { holder: _gone, ...rest } = machine;
        next.set(claimant, rest);
      }
      return next ?? all;
    });
    yield* Ref.update(pairedNames, (all) => {
      const next = new Map(all);
      next.delete(instanceId);
      return next;
    });
  });

  /**
   * Machines that waited only on an environment another machine held (settled with no verdict, an
   * older Noli aside):
   * with that machine forgotten, they are followed again.
   */
  const releaseClaims = Effect.gen(function* () {
    const all = yield* Ref.get(routes);
    const waiting = yield* SubscriptionRef.get(pending);
    for (const instanceId of yield* Ref.get(settled)) {
      if ((all.get(instanceId)?.verdict ?? null) !== null) continue;
      // An older Noli is not waiting on a claim: nothing here changes what it answers.
      if (waiting.get(instanceId)?.reason === "older") continue;
      yield* toggle(settled, instanceId, false);
    }
    yield* followAll;
  });

  /** Whether the registry still holds the environment. */
  const registered = (environmentId: EnvironmentId) =>
    SubscriptionRef.get(registry.entries).pipe(Effect.map((all) => all.has(environmentId)));

  /**
   * Saves a document listing the environment in `forgetting` and marks it as being removed, under
   * the apply lock. One the registry does not hold is registered first, suspended, as `reattach`
   * does, so its removal runs the data cleanup rather than counting as done; one it still cannot
   * register stays listed, unmarked, for a later try.
   */
  const markedRemoved = (
    environmentId: EnvironmentId,
    transform: (current: MeshMachinesDocument) => MeshMachinesDocument,
  ) =>
    applyLock.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* saveDocument(transform);
        const binding = forgettingOf(next).find((other) => other.environmentId === environmentId);
        if (binding === undefined) return false;
        if (!(yield* registered(environmentId))) {
          yield* registry.reconcilePlatform(yield* snapshotOf([binding]));
        }
        const begun = yield* registered(environmentId);
        if (begun) removing.add(environmentId);
        return begun;
      }).pipe(Effect.uninterruptible),
    );

  /** A removal `markedRemoved` listed but could not register goes through only at a later try. */
  const removalBegun = (begun: boolean, environmentId: EnvironmentId) =>
    begun ? Effect.void : Effect.fail(new PlatformEnvironmentRemovalError({ environmentId }));

  /**
   * Applies the snapshot until the registry has let the environment go: its removal is best
   * effort, and an identical snapshot tries it again. Left over, it stays in the stored record's
   * `forgetting`: each apply, a later Forget and the next launch try again.
   */
  const applyRemoved = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    pendingOff.delete(environmentId);
    yield* apply.pipe(
      // Taken over meanwhile by a machine paired again: it is that machine's now, not to remove.
      // Done once the stored record no longer lists it, too: until then a claimant waits.
      Effect.andThen(
        Effect.zipWith(
          registered(environmentId),
          holderOf(environmentId),
          (still, holder) => (still && holder === undefined) || removing.has(environmentId),
        ),
      ),
      Effect.flatMap((still) =>
        still ? Effect.fail(new PlatformEnvironmentRemovalError({ environmentId })) : Effect.void,
      ),
      Effect.retry({ times: 3, schedule: backoff }),
    );
  });

  /**
   * Holds every machine that holds the environment (its loop ends, none starts), so the binding
   * found is the one forgotten, then forgets it: a machine in Mesh Core first, by its instance,
   * or else the retired binding.
   */
  const forgetHeld = Effect.fn("mobile.mesh.forgetHeld")(function* (
    environmentId: EnvironmentId,
    holding: Set<string>,
    expected?: string,
  ) {
    let holder = yield* holderOf(environmentId);
    while (holder !== undefined && !holding.has(holder.instanceId)) {
      yield* hold(holder.instanceId, holding);
      holder = yield* holderOf(environmentId);
    }
    const machine = holder;
    // The machine the user was shown, checked once holding: another one holding the environment
    // now keeps it, and one that moved elsewhere meanwhile keeps its new one.
    if (expected !== undefined && machine !== undefined && machine.instanceId !== expected) {
      return "takenOver" as const;
    }
    if (expected !== undefined && machine === undefined) {
      const moved = yield* machineFor(expected);
      if (moved !== undefined && moved.environmentId !== environmentId) return "moved" as const;
    }
    if (machine !== undefined) {
      // Suspended and refusing first: whatever Mesh Core does, the entry connects nothing.
      yield* stopForwarding(machine);
      // The intent is saved first, so a kill before the rest finishes leaves a mark the next launch
      // finishes; the machine is not followed meanwhile.
      if (machine.forgetting !== true) {
        yield* saveDocument((latest) => ({
          ...latest,
          machines: latest.machines.map((other) =>
            other.instanceId === machine.instanceId && other.environmentId === environmentId
              ? { ...other, forgetting: true as const }
              : other,
          ),
        }));
      }
      // Mesh Core forgets it first: a pairing left there would come back with the next status.
      // One it no longer pairs (`not_paired`) is forgotten here all the same. Its node is opened
      // for it, if it is not yet.
      if (forwardedDial === undefined) yield* ensureStarted;
      yield* callOpen(() => native.forget(machine.instanceId)).pipe(
        Effect.catchIf(
          (error) => error.code === "not_paired",
          () => Effect.void,
        ),
      );
      // Once Mesh Core has forgotten it, the rest is one step an interruption cannot split.
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          // Reserved as it leaves the machines, in the same save: no other machine claims it,
          // with its data, until the registry has let it go, even across a kill. Marked under the
          // apply lock, so no snapshot removes it unmarked.
          const begun = yield* markedRemoved(environmentId, (current) =>
            withForgetting(
              {
                ...current,
                machines: current.machines.filter(
                  (other) =>
                    other.instanceId !== machine.instanceId ||
                    other.environmentId !== environmentId,
                ),
              },
              [
                ...forgettingOf(current).filter(
                  (binding) => binding.environmentId !== environmentId,
                ),
                { instanceId: machine.instanceId, environmentId, label: machine.label },
              ],
            ),
          );
          yield* startsClean(machine.instanceId);
          pendingOff.delete(environmentId);
          yield* removalBegun(begun, environmentId);
          yield* applyRemoved(environmentId);
        }),
      );
      return "forgotten" as const;
    }
    const current = yield* Ref.get(document);
    if (current.retired.some((binding) => binding.environmentId === environmentId)) {
      // Only the shown machine's own earlier binding: another machine's is not the user's to lose.
      const outcome = yield* forgetRetiredBinding(environmentId, expected);
      return outcome === "changed" && expected === undefined ? ("forgotten" as const) : outcome;
    }
    // Dropped by an earlier Forget whose registry removal did not finish: tried again, registered
    // first if this process has not had it.
    const listed = current.forgetting?.find((binding) => binding.environmentId === environmentId);
    if (listed !== undefined && expected !== undefined && listed.instanceId !== expected) {
      return "changed" as const;
    }
    if (listed !== undefined) {
      const begun = removing.has(environmentId) || (yield* reattach([listed])).has(environmentId);
      yield* removalBegun(begun, environmentId);
      yield* applyRemoved(environmentId);
      return "forgotten" as const;
    }
    // The shown machine is not stored any more: whatever holds the environment now is not it.
    if (expected !== undefined) return "changed" as const;
    // Not a Mesh machine's: the registry's own Remove.
    yield* registry.remove(environmentId);
    return "forgotten" as const;
  });

  /**
   * Forgets a retired binding, and only that: moved to `forgetting` in the save itself, so a
   * machine that took the environment over meanwhile keeps it, and nothing is deleted.
   */
  const forgetRetiredBinding = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    instanceId?: string,
  ) {
    let removed = false;
    yield* markedRemoved(environmentId, (latest) => {
      // The binding the user was shown, as it still stands: another machine's retired binding
      // for the environment (taken back, then retired again) is not this one.
      const binding = latest.retired.find(
        (other) =>
          other.environmentId === environmentId &&
          (instanceId === undefined || other.instanceId === instanceId),
      );
      removed = binding !== undefined;
      if (binding === undefined) return latest;
      return withForgetting(
        {
          ...latest,
          retired: latest.retired.filter((other) => other.environmentId !== environmentId),
        },
        [...forgettingOf(latest).filter((other) => other.environmentId !== environmentId), binding],
      );
    }).pipe(
      Effect.flatMap((begun) =>
        removed
          ? removalBegun(begun, environmentId).pipe(Effect.andThen(applyRemoved(environmentId)))
          : Effect.void,
      ),
      Effect.uninterruptible,
    );
    // Taken back by a machine meanwhile: its data is in use again, and nothing was deleted.
    if (!removed && (yield* holderOf(environmentId)) !== undefined) return "takenOver" as const;
    // Another machine's now, or registered again: nothing was deleted. Gone altogether, it was
    // deleted meanwhile.
    if (!removed) {
      const latest = yield* Ref.get(document);
      const listed = [...latest.retired, ...forgettingOf(latest)].some(
        (binding) => binding.environmentId === environmentId,
      );
      return listed || (yield* registered(environmentId))
        ? ("changed" as const)
        : ("forgotten" as const);
    }
    return "forgotten" as const;
  });

  const forgetRetired: MeshFollower["forgetRetired"] = Effect.fn("mobile.mesh.forgetRetired")(
    function* ({ instanceId, environmentId }) {
      yield* requireSeeded;
      // A machine whose Forget did not finish, shown with the unfinished deletions: finished now.
      const holder = yield* holderOf(environmentId);
      if (holder?.instanceId === instanceId && holder.forgetting === true) {
        const outcome = yield* forgetMachine(environmentId, instanceId);
        return outcome === "moved" ? ("changed" as const) : outcome;
      }
      const current = yield* Ref.get(document);
      // Listed already by an acknowledgement whose removal did not finish: tried again, as
      // Forget does, unless a machine holds the environment now.
      const listed = current.forgetting?.find(
        (binding) => binding.environmentId === environmentId && binding.instanceId === instanceId,
      );
      if (listed !== undefined && (yield* holderOf(environmentId)) === undefined) {
        const begun = removing.has(environmentId) || (yield* reattach([listed])).has(environmentId);
        yield* removalBegun(begun, environmentId);
        yield* applyRemoved(environmentId);
        return "forgotten" as const;
      }
      return yield* forgetRetiredBinding(environmentId, instanceId);
    },
    oneCommand,
  );

  const forgetMachine = (environmentId: EnvironmentId, instanceId?: string) => {
    const holding = new Set<string>();
    return forgetHeld(environmentId, holding, instanceId).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* release(holding);
          // A machine still stored (it moved away) follows again; one whose Forget is still to
          // finish (Mesh Core kept it) does not.
          for (const instanceId of holding) {
            if ((yield* machineFor(instanceId)) !== undefined) {
              yield* startLoop(instanceId, yield* nameOf(instanceId));
            }
          }
        }),
      ),
    );
  };

  const forget: MeshFollower["forget"] = Effect.fn("mobile.mesh.forget")(function* (
    environmentId,
    instanceId,
  ) {
    yield* requireSeeded;
    return yield* forgetMachine(environmentId, instanceId);
  }, oneCommand);

  /**
   * Off, held throughout (no status or event starts a loop meanwhile): its loop ends, then the
   * switch is saved, the entry suspended and the listener told to refuse, in one step an
   * interruption cannot split once the save is made.
   */
  const switchOff = Effect.fnUntraced(function* (
    found: StoredMachine,
    environmentId: EnvironmentId,
  ) {
    // Looked up again: the loop the hold ended may have moved it to another environment. The
    // switch is then the environment's holder's now (a retired binding, or a machine that took
    // it over), and is set as such.
    const machine = yield* holderOf(environmentId);
    if (machine?.instanceId !== found.instanceId) return yield* setEnabled(environmentId, false);
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        if (machine.enabled) {
          yield* saveDocument((current) => ({
            ...current,
            machines: current.machines.map((other) =>
              other.instanceId === machine.instanceId ? { ...other, enabled: false } : other,
            ),
          }));
        }
        // Switching it on again connects nothing before a fresh session lets the listener forward.
        yield* stopForwarding(machine);
        yield* switchOffInRegistry(machine.environmentId);
      }),
    );
  });

  const switchedOn = (environmentId: EnvironmentId) => (current: MeshMachinesDocument) => ({
    ...current,
    machines: current.machines.map((other) =>
      other.environmentId === environmentId ? { ...other, enabled: true } : other,
    ),
  });

  const setEnabled: MeshFollower["setEnabled"] = Effect.fn("mobile.mesh.setEnabled")(
    function* (environmentId, enabled) {
      yield* requireSeeded;
      const machine = yield* holderOf(environmentId);
      if (machine === undefined) {
        // A retired binding's switch is stored with it, so it outlives the process.
        const retired = (yield* Ref.get(document)).retired.some(
          (binding) => binding.environmentId === environmentId,
        );
        if (!retired) return yield* registry.setEnabled(environmentId, enabled);
        // Checked again in the save: a machine may have taken it over meanwhile, and then the
        // switch is that machine's.
        let taken = false;
        yield* saveDocument((current) => {
          taken = !current.retired.some((binding) => binding.environmentId === environmentId);
          if (taken) return current;
          return {
            ...current,
            retired: current.retired.map((binding) =>
              binding.environmentId === environmentId ? { ...binding, enabled } : binding,
            ),
          };
        });
        if (taken) return yield* setEnabled(environmentId, enabled);
        if (!enabled) return yield* switchOffInRegistry(environmentId);
        // Under the apply lock, as a stored machine's switch-on: no install walks it meanwhile.
        return yield* applyLock.withPermits(1)(
          Effect.suspend(() => {
            pendingOff.delete(environmentId);
            return registry.setEnabled(environmentId, true);
          }),
        );
      }
      if (!enabled) {
        // Still on afterwards (not saved, interrupted, or it moved to another environment while
        // held): followed again. `startLoop` leaves it alone if it is off.
        const mine = new Set<string>();
        return yield* hold(machine.instanceId, mine).pipe(
          Effect.andThen(switchOff(machine, environmentId)),
          Effect.ensuring(
            Effect.suspend(() =>
              mine.has(machine.instanceId)
                ? release(mine).pipe(Effect.andThen(startLoop(machine.instanceId, machine.label)))
                : Effect.void,
            ),
          ),
        );
      }
      // The registry first, so a switch it refuses is never saved as on; a failed save puts it back.
      // A stale entry is switched on too, so the install replacing it starts on. Under the apply
      // lock (then save, as removals take them), so no install walks the pending switch-off
      // meanwhile; uninterruptible, so nothing splits switch and save.
      yield* applyLock.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* registry
              .setEnabled(environmentId, true)
              .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
            if (!machine.enabled) {
              yield* saveDocument(switchedOn(environmentId)).pipe(
                Effect.tapError(() =>
                  registry.setEnabled(environmentId, false).pipe(Effect.ignore),
                ),
              );
            }
            pendingOff.delete(environmentId);
          }),
        ),
      );
      yield* startLoop(machine.instanceId, machine.label, "retry");
    },
  );

  const retry: MeshFollower["retry"] = Effect.fn("mobile.mesh.retry")(function* (environmentId) {
    yield* ensureSeeded(1);
    const machine = yield* holderOf(environmentId);
    if (machine !== undefined) {
      // Started apart: opening the node can take seconds, and commands run one at a time.
      if (forwardedDial === undefined) yield* Effect.forkIn(startNode, scope);
      yield* startLoop(machine.instanceId, machine.label, "retry");
    }
    yield* registry.retryNow(environmentId);
  });

  const retryMachine: MeshFollower["retryMachine"] = Effect.fn("mobile.mesh.retryMachine")(
    function* (instanceId) {
      yield* ensureSeeded(1);
      if (forwardedDial === undefined) yield* Effect.forkIn(startNode, scope);
      yield* startLoop(instanceId, yield* nameOf(instanceId), "retry");
      // A stored machine's registration is asked to reconnect now too, as the row's Retry does.
      const stored = yield* machineFor(instanceId);
      if (stored?.enabled === true) yield* registry.retryNow(stored.environmentId);
    },
  );

  /** Holds every given machine for a command, and lets each go after it, following it again. */
  const holdingAll = <A, E>(
    instanceIds: ReadonlyArray<string>,
    command: Effect.Effect<A, E>,
  ): Effect.Effect<A, E> => {
    const mine = new Set<string>();
    return Effect.forEach(instanceIds, (instanceId) => hold(instanceId, mine), {
      discard: true,
    }).pipe(
      Effect.andThen(command),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* release(mine);
          const paired = yield* Ref.get(pairedNames);
          // Only those it held: one it never reached keeps its turn under way.
          for (const instanceId of mine) {
            if ((yield* machineFor(instanceId)) !== undefined || paired.has(instanceId)) {
              yield* startLoop(instanceId, yield* nameOf(instanceId));
            }
          }
        }),
      ),
    );
  };

  const forgetPaired: MeshFollower["forgetPaired"] = Effect.fn("mobile.mesh.forgetPaired")(
    function* (instanceId) {
      yield* requireSeeded;
      return yield* holdingAll(
        [instanceId],
        Effect.gen(function* () {
          // Learned meanwhile (the loop the hold ended may have read its descriptor): its
          // environment may hold data, so nothing is done here without the user's say.
          if ((yield* machineFor(instanceId)) !== undefined) return "nowRegistered" as const;
          if (forwardedDial === undefined) yield* ensureStarted;
          yield* callOpen(() => native.forget(instanceId)).pipe(
            Effect.catchIf(
              (error) => error.code === "not_paired",
              () => Effect.void,
            ),
          );
          yield* startsClean(instanceId);
          return "forgotten" as const;
        }),
      );
    },
    oneCommand,
  );

  /**
   * Whether the older record's machine answers as itself. Its node is waited for first, a little:
   * a path not up yet (just back in the foreground) says nothing. Unreachable, or not paired, lets
   * a hand-over go on; an answer, a denial among them, refuses it; anything else (cancelled,
   * busy) decides nothing, and fails it.
   */
  const probeHolder = Effect.fnUntraced(function* (holderInstanceId: string) {
    const unreachable = (error: MeshNativeCallError) =>
      error.code === "unavailable" || error.code === "not_paired";
    const answering = (error: MeshNativeCallError) =>
      ["denied", "protocol", "too_large"].includes(error.code);
    // Its own wait, beside any the machine's loop has out (commands run one at a time, and it
    // is bounded): the shared one may belong to an earlier foreground.
    const ready = yield* call(() => native.waitReady(holderInstanceId, 10_000)).pipe(
      Effect.as("ready" as const),
      Effect.catchIf(unreachable, () => Effect.succeed("unreachable" as const)),
      Effect.catchIf(answering, () => Effect.succeed("answers" as const)),
    );
    if (ready !== "ready") return ready;
    // Its node answers, so a read that cannot get through (a timeout among them) decides nothing
    // and fails the command: only a machine Mesh Core does not pair lets it go on from here.
    return yield* exchange(holderInstanceId, () => native.descriptor(holderInstanceId)).pipe(
      Effect.as("answers" as const),
      Effect.catchIf(
        (error) => error.code === "not_paired",
        () => Effect.succeed("unreachable" as const),
      ),
      Effect.catchIf(answering, () => Effect.succeed("answers" as const)),
    );
  });

  const handOver: MeshFollower["handOver"] = Effect.fn("mobile.mesh.handOver")(function* (claim) {
    // The foreground the user asked in: the command keeps to it, from before the holds on.
    const began = yield* Ref.get(epoch);
    if (!(yield* Ref.get(foreground)))
      return yield* new MeshNativeCallError({ code: "background" });
    yield* requireSeeded;
    const { instanceId, holderInstanceId, environmentId } = claim;
    /** The claim the user confirmed, still as it stands: anything else hands nothing over. */
    const stands = Effect.gen(function* () {
      const waiting = (yield* SubscriptionRef.get(pending)).get(instanceId);
      return (
        waiting?.reason === "waiting" &&
        waiting.holder?.instanceId === holderInstanceId &&
        waiting.holder.environmentId === environmentId &&
        (yield* machineFor(instanceId)) === undefined &&
        (yield* machineFor(holderInstanceId))?.environmentId === environmentId
      );
    });
    yield* holdingAll(
      [holderInstanceId, instanceId],
      Effect.gen(function* () {
        // Checked once both are held, in one foreground throughout. The waiting machine first,
        // as it is now: still paired, and its descriptor (read over this phone's own path, so
        // that path is shown to work) still reporting the environment the user was shown.
        if (!(yield* stands)) return yield* new MeshHandOverError({ reason: "not_waiting" });
        /** The command's foreground still holds: the app has not left it, even for a moment. */
        const stillForeground = Effect.gen(function* () {
          const now = yield* Ref.get(epoch);
          if ((yield* Ref.get(foreground)) && now === began && reportedEpoch <= began) return;
          return yield* new MeshNativeCallError({ code: "background" });
        });
        yield* stillForeground;
        if (forwardedDial === undefined) yield* ensureStarted;
        const { paired, online } = yield* call(() => native.presence());
        if (!paired.includes(instanceId)) {
          return yield* new MeshHandOverError({ reason: "not_waiting" });
        }
        // A read of the waiting machine that gets nowhere is that machine's, not the holder's.
        const claimant = readDescriptor(
          yield* exchange(instanceId, () => native.descriptor(instanceId)).pipe(
            Effect.catchTags({
              MeshNativeCallError: () =>
                Effect.fail(new MeshHandOverError({ reason: "claimant_unreachable" })),
            }),
          ),
        );
        if (Option.isNone(claimant) || claimant.value.environmentId !== environmentId) {
          return yield* new MeshHandOverError({ reason: "not_waiting" });
        }
        // Then the holder. One that answered after the claim was made is another machine
        // answering beside it; one that answered only before may be this one before its reset.
        // A claim with no date (none should be) counts as made before any answer.
        const answeredSince = () =>
          (answeredAt.get(holderInstanceId) ?? 0) > (claimedAt.get(instanceId)?.at ?? -1);
        if (answeredSince()) return yield* new MeshHandOverError({ reason: "holder_online" });
        // What discovery last found can only refuse: a holder found online is another machine,
        // paired or not (one Mesh Core no longer pairs cannot be asked at all).
        if (online.includes(holderInstanceId)) {
          return yield* new MeshHandOverError({ reason: "holder_online" });
        }
        if ((yield* probeHolder(holderInstanceId)) === "answers") {
          yield* answered(holderInstanceId);
          return yield* new MeshHandOverError({ reason: "holder_online" });
        }
        const old = yield* machineFor(holderInstanceId);
        if (old === undefined) return yield* new MeshHandOverError({ reason: "not_waiting" });
        yield* stopForwarding(old);
        // Checked again right before what cannot be undone, and after it nothing waits.
        yield* stillForeground;
        if (answeredSince()) return yield* new MeshHandOverError({ reason: "holder_online" });
        // The old pin goes from Mesh Core: it would come back with the next status as a claim.
        if (paired.includes(holderInstanceId)) {
          yield* call(() => native.forget(holderInstanceId)).pipe(
            Effect.catchIf(
              (error) => error.code === "not_paired",
              () => Effect.void,
            ),
          );
        }
        const name = (yield* SubscriptionRef.get(pending)).get(instanceId)?.name ?? "";
        // The waiting machine takes the record's place, with its environment, data and switch,
        // checked again in the save. The entry stays suspended until the new machine's own grant.
        let taken = false;
        yield* saveDocument((current) => {
          const holder = current.machines.find(
            (machine) => machine.instanceId === holderInstanceId,
          );
          if (
            holder?.environmentId !== environmentId ||
            current.machines.some((machine) => machine.instanceId === instanceId)
          ) {
            return current;
          }
          taken = true;
          // The record is kept for the new machine, data and all: a Forget of the old one that
          // did not finish is not carried over to it.
          const { forgetting: _forgotten, ...kept } = holder;
          return {
            ...current,
            machines: current.machines.map((machine) =>
              machine === holder ? { ...kept, instanceId, label: name || holder.label } : machine,
            ),
          };
        }).pipe(Effect.andThen(apply), Effect.uninterruptible);
        if (!taken) return yield* new MeshHandOverError({ reason: "not_waiting" });
        yield* startsClean(holderInstanceId);
        yield* startsClean(instanceId);
        // Other machines that waited on the same environment wait on the new holder now.
        yield* Effect.forkIn(releaseClaims, scope);
      }),
    );
  }, oneCommand);

  /** A node found off: every machine stops as `turnOff` stops it, short of the node. */
  const stopAll = Effect.gen(function* () {
    yield* Ref.set(off, true);
    yield* loopLock.withPermits(1)(FiberMap.clear(loops));
    for (const machine of (yield* Ref.get(document)).machines) yield* stopForwarding(machine);
  });

  /** A node the user turned off before this launch. */
  const offAtLaunch = Effect.fnUntraced(function* (enabled: boolean) {
    if (!offFromStatus) return;
    offFromStatus = false;
    if (!enabled) yield* stopAll;
  });

  const turnOff: MeshFollower["turnOff"] = Effect.gen(function* () {
    const wasOff = yield* Ref.get(off);
    offFromStatus = false;
    // Each turn under way stops its machine as it ends; the rest are stopped here.
    yield* stopAll;
    // A node found closed is opened and turned off, or it would come back on when it next opens.
    // Not turned off, unless the node says it is: as it was before (followed again, if it was on).
    yield* callOpen(() => native.disconnect()).pipe(
      Effect.onError(() =>
        asNodeSays(wasOff ? Effect.void : Ref.set(off, false).pipe(Effect.andThen(followAll))),
      ),
    );
  }).pipe(Effect.withSpan("mobile.mesh.turnOff"));

  const turnOn: MeshFollower["turnOn"] = Effect.gen(function* () {
    // Not turned on, unless the node says it is: left as it was.
    yield* callOpen(() => native.enable()).pipe(Effect.onError(() => asNodeSays(Effect.void)));
    // Only once it took: a node still off then says so in its first status.
    offFromStatus = false;
    yield* Ref.set(off, false);
    yield* followAll;
  }).pipe(Effect.withSpan("mobile.mesh.turnOn"));

  /** After a switch that failed, Mesh is off or on as the node says; `unknown` if it cannot say. */
  const asNodeSays = (unknown: Effect.Effect<void>) =>
    call(() => native.enabled()).pipe(
      Effect.matchEffect({
        onFailure: () => unknown,
        onSuccess: (enabled) =>
          Effect.suspend(() => {
            offFromStatus = false;
            return enabled ? Ref.set(off, false).pipe(Effect.andThen(followAll)) : stopAll;
          }),
      }),
    );

  /** A stored binding as `forgetting` lists it. */
  const asBinding = (binding: RetiredBinding | StoredMachine): RetiredBinding => ({
    instanceId: binding.instanceId,
    environmentId: binding.environmentId,
    label: binding.label,
  });

  /**
   * The chosen stored bindings forgotten in one save that lists each in `forgetting`, then applied
   * until the registry has let them all go: their cached data, drafts and outbox go with them.
   * Only those moved here are marked as being removed; earlier listings keep their own state.
   * `settle` changes the same save, so what it records goes with them or not at all.
   */
  const forgetBindings = Effect.fnUntraced(function* (
    chosen: (binding: RetiredBinding | StoredMachine) => boolean,
    settle: (document: MeshMachinesDocument) => MeshMachinesDocument = (document) => document,
  ) {
    let moved: ReadonlyArray<RetiredBinding> = [];
    let movedMachines: ReadonlyArray<StoredMachine> = [];
    const begun = new Set<EnvironmentId>();
    yield* applyLock.withPermits(1)(
      Effect.gen(function* () {
        yield* saveDocument((latest) => {
          moved = [...latest.machines, ...latest.retired].filter(chosen).map(asBinding);
          movedMachines = latest.machines.filter(chosen);
          if (moved.length === 0) return settle(latest);
          return settle(
            withForgetting(
              {
                ...latest,
                machines: latest.machines.filter((machine) => !chosen(machine)),
                retired: latest.retired.filter((binding) => !chosen(binding)),
              },
              [...forgettingOf(latest), ...moved],
            ),
          );
        });
        // As `markedRemoved`: those the registry does not hold are registered first, suspended,
        // in a snapshot that keeps every one moved, so none is removed before it is marked. A
        // machine it holds as itself stays so, so its removal clears its own credential.
        let unheld = false;
        for (const binding of moved) unheld ||= !(yield* registered(binding.environmentId));
        if (unheld) {
          const held = yield* SubscriptionRef.get(registry.entries);
          const all = yield* Ref.get(routes);
          const kept = moved.map((binding) => {
            const machine = movedMachines.find(
              (other) =>
                other.instanceId === binding.instanceId &&
                other.environmentId === binding.environmentId,
            );
            const target = held.get(binding.environmentId)?.target;
            return machine !== undefined &&
              target?._tag === "BearerConnectionTarget" &&
              target.connectionId === meshConnectionId(machine.instanceId)
              ? machineRegistration(machine, all.get(machine.instanceId) ?? EMPTY_ROUTE)
              : retiredRegistration(binding);
          });
          yield* registry.reconcilePlatform([...(yield* snapshotOf()), ...kept]);
        }
        for (const binding of moved) {
          if (!(yield* registered(binding.environmentId))) continue;
          removing.add(binding.environmentId);
          begun.add(binding.environmentId);
        }
      }).pipe(Effect.uninterruptible),
    );
    for (const binding of moved) {
      yield* startsClean(binding.instanceId);
      pendingOff.delete(binding.environmentId);
    }
    for (const binding of moved) {
      if (begun.has(binding.environmentId)) yield* applyRemoved(binding.environmentId);
    }
    for (const binding of moved) {
      yield* removalBegun(begun.has(binding.environmentId), binding.environmentId);
    }
  });

  const storedBindings = Ref.get(document).pipe(
    Effect.map((current) => [...current.machines, ...current.retired]),
  );

  const sameBinding = (a: MeshBinding) => (b: MeshBinding) =>
    a.instanceId === b.instanceId && a.environmentId === b.environmentId;
  const toTarget = ({ instanceId, environmentId }: MeshBinding): MeshBinding => ({
    instanceId,
    environmentId,
  });

  /** Fails, with nothing done, when the command would delete a binding the user was not told of. */
  const within = (targets: ReadonlyArray<MeshBinding>, expected: ReadonlyArray<MeshBinding>) =>
    targets.every((binding) => expected.some(sameBinding(binding)))
      ? Effect.void
      : Effect.fail(new MeshTargetsChangedError());

  /**
   * Only the bindings the user was told of, each still held as it was: one a machine took over
   * meanwhile, or learned since, is another binding and stays.
   */
  const confirmedIn = (expected: ReadonlyArray<MeshBinding>) => (binding: MeshBinding) =>
    expected.some(sameBinding(binding));

  const resetTargets: MeshFollower["resetTargets"] = Effect.gen(function* () {
    yield* requireSeeded;
    return (yield* storedBindings).map(toTarget);
  });

  const resetIdentity: MeshFollower["resetIdentity"] = Effect.fn("mobile.mesh.resetIdentity")(
    function* (expected) {
      yield* requireSeeded;
      const instances = (yield* Ref.get(document)).machines.map((machine) => machine.instanceId);
      return yield* holdingAll(
        instances,
        Effect.gen(function* () {
          yield* within(yield* storedBindings, expected);
          for (const machine of (yield* Ref.get(document)).machines) {
            yield* stopForwarding(machine);
          }
          if (forwardedDial === undefined) yield* ensureStarted;
          // The intent first, with this device's identity now: a kill or a failed save after the
          // reset commits leaves it for the next launch, which finishes it if the identity changed.
          const bindings = (yield* storedBindings).filter(confirmedIn(expected)).map(toTarget);
          const intent =
            bindings.length === 0 ? undefined : { identity: yield* nodeIdentity, bindings };
          if (intent !== undefined) {
            yield* saveDocument((latest) => withResetting(latest, intent));
          } else {
            // An older reset's intent lists nothing still stored: it goes, as best it can.
            const older = (yield* Ref.get(document)).resetting;
            if (older !== undefined) yield* clearResetIntent(older);
          }
          // Nothing changes if the reset fails before it commits (a locked key): every machine
          // follows again. One that fails after (`reset_incomplete`) has dropped every pairing,
          // so the bindings go all the same; the next start finishes the reset.
          const finished = yield* call(() => native.reset()).pipe(
            Effect.as(true),
            Effect.catchIf(
              (error) => error.code === "reset_incomplete",
              (error) =>
                Effect.logWarning("The Mesh identity reset did not finish", error).pipe(
                  Effect.as(false),
                ),
            ),
            // Settled at once if the identity shows it did not commit; if it did, or cannot be
            // read, the intent is left for the next settling.
            Effect.tapError(() =>
              intent === undefined
                ? Effect.void
                : nodeIdentity.pipe(
                    Effect.flatMap((identity) =>
                      identity === intent.identity ? clearResetIntent(intent) : Effect.void,
                    ),
                    Effect.ignore,
                  ),
            ),
          );
          // A new identity starts with Mesh on, as the node does.
          offFromStatus = false;
          yield* Ref.set(off, false);
          // The reset has happened, so it is not the user's to repeat: a removal that does not
          // finish stays listed and is tried again; a save that fails leaves the old bindings,
          // shown as no longer paired, and says so (`leftover`) for the user to forget them.
          if (intent === undefined) return finished ? ("done" as const) : ("incomplete" as const);
          // The intent goes in the same save as the bindings: none is left to outlive them.
          return yield* forgetBindings(confirmedIn(expected), settledIntent(intent)).pipe(
            // Committed, with the old key still to delete: the next start finishes it.
            Effect.as(finished ? ("done" as const) : ("incomplete" as const)),
            Effect.catchTags({
              PlatformEnvironmentRemovalError: (error) =>
                warnRarely("A Mesh removal after the reset did not finish yet", error).pipe(
                  Effect.as(finished ? ("done" as const) : ("incomplete" as const)),
                ),
              MeshMachineStoreError: (error) =>
                warnRarely("The Mesh bindings after the reset could not be saved", error).pipe(
                  Effect.as("leftover" as const),
                ),
            }),
          );
        }),
      );
    },
    oneCommand,
  );

  /** This device's identity as the node reports it; an empty one is none to compare. */
  const nodeIdentity = call(() => native.identity()).pipe(
    Effect.filterOrFail(
      (identity) => identity !== "",
      () => new MeshNativeCallError({ code: "internal", detail: "no instance id" }),
    ),
  );

  const sameIntent = (a: ResetIntent | undefined, b: ResetIntent) =>
    a !== undefined &&
    a.identity === b.identity &&
    a.bindings.length === b.bindings.length &&
    a.bindings.every((binding) => b.bindings.some(sameBinding(binding)));

  /** Without the reset intent, if it is still this one: a newer reset's is not this one's to drop. */
  const settledIntent =
    (intent: ResetIntent | undefined) =>
    (document: MeshMachinesDocument): MeshMachinesDocument =>
      intent !== undefined && sameIntent(document.resetting, intent)
        ? withResetting(document, undefined)
        : document;

  /** The reset intent, gone once its reset is settled; a save that fails leaves it to launch. */
  const clearResetIntent = (intent: ResetIntent | undefined) =>
    intent === undefined
      ? Effect.void
      : saveDocument(settledIntent(intent)).pipe(
          Effect.asVoid,
          Effect.catch((error) => warnRarely("Could not clear a settled Mesh reset", error)),
        );

  /**
   * A reset a kill or a failed save left unsettled: if the node's identity changed, it committed,
   * so the bindings the user agreed to delete go, but not one of a machine paired again since (a
   * reset drops every pairing). If not, nothing happened, and they stay.
   */
  const settleReset = Effect.fnUntraced(function* () {
    // Read under the command lock: an intent another pass settled, or a newer reset's, as it is now.
    const intent = (yield* Ref.get(document)).resetting;
    if (intent === undefined) return;
    if (forwardedDial === undefined) yield* ensureStarted;
    if ((yield* nodeIdentity) === intent.identity) return yield* clearResetIntent(intent);
    const paired = new Set((yield* call(() => native.presence())).paired);
    // A machine paired since is its binding now; its earlier, retired ones still go.
    const spared = (yield* Ref.get(document)).machines.filter((machine) =>
      paired.has(machine.instanceId),
    );
    const chosen = (binding: MeshBinding) =>
      intent.bindings.some(sameBinding(binding)) && !spared.some(sameBinding(binding));
    const going = (yield* Ref.get(document)).machines.filter(chosen);
    yield* holdingAll(
      going.map((machine) => machine.instanceId),
      Effect.gen(function* () {
        for (const machine of going) yield* stopForwarding(machine);
        yield* forgetBindings(chosen, settledIntent(intent)).pipe(
          Effect.catchTags({
            PlatformEnvironmentRemovalError: (error) =>
              warnRarely("A Mesh removal after the reset did not finish yet", error),
          }),
        );
      }),
    );
  }, settledPairings);

  /**
   * What a kill or a failure left unfinished, finished once the node is open in the foreground
   * (never in a cold start in the background): a reset to settle, then each Forget marked.
   */
  const settlePending: Effect.Effect<void> = Effect.gen(function* () {
    if (!seeded || forwardedDial === undefined || !(yield* Ref.get(foreground))) return;
    if ((yield* Ref.get(document)).resetting !== undefined) {
      yield* settleReset().pipe(
        Effect.catch((error) => warnRarely("Could not settle a Mesh identity reset", error)),
      );
    }
    for (const machine of (yield* Ref.get(document)).machines) {
      if (machine.forgetting !== true) continue;
      yield* oneCommand(
        Effect.gen(function* () {
          // Still marked, under the lock: one another pass finished, then paired again, is not
          // this Forget's.
          const holder = yield* holderOf(machine.environmentId);
          if (holder?.instanceId !== machine.instanceId || holder.forgetting !== true) return;
          yield* forgetMachine(machine.environmentId, machine.instanceId);
        }),
      ).pipe(Effect.catch((error) => warnRarely("Could not finish a Mesh Forget", error)));
    }
  });
  /**
   * Apart: what started the node goes on meanwhile. One pass at a time; asked again meanwhile,
   * one more after it.
   */
  let settling = false;
  let settleAgain = false;
  const settleLater: Effect.Effect<void> = Effect.suspend(() => {
    if (settling) {
      settleAgain = true;
      return Effect.void;
    }
    settling = true;
    const passes = Effect.gen(function* () {
      do {
        settleAgain = false;
        yield* settlePending;
      } while (settleAgain);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          settling = false;
          // Asked between the last pass and here: not lost.
          return settleAgain ? settleLater : Effect.void;
        }),
      ),
    );
    return Effect.forkIn(passes, scope).pipe(Effect.asVoid);
  }).pipe(
    // Never cut between the flag and the fork: a flag left set would drop every later request.
    Effect.uninterruptible,
  );

  /** The bindings of machines Mesh Core no longer pairs, asked of the node itself. */
  const unpairedBindings = Effect.gen(function* () {
    const paired = new Set((yield* call(() => native.presence())).paired);
    return (yield* storedBindings).filter((binding) => !paired.has(binding.instanceId));
  });

  const stateResetTargets: MeshFollower["stateResetTargets"] = Effect.gen(function* () {
    yield* requireSeeded;
    return (yield* unpairedBindings).map(toTarget);
  });

  const acknowledgeStateReset: MeshFollower["acknowledgeStateReset"] = Effect.fn(
    "mobile.mesh.acknowledgeStateReset",
  )(function* (expected) {
    yield* requireSeeded;
    // Forgotten first: if the removal does not finish, the reset is still there to acknowledge.
    // A machine paired since the reset keeps its binding and its data (`settledPairings`).
    const instances = (yield* Ref.get(document)).machines.map((machine) => machine.instanceId);
    yield* holdingAll(
      instances,
      Effect.gen(function* () {
        const gone = yield* unpairedBindings;
        yield* within(gone, expected);
        for (const machine of (yield* Ref.get(document)).machines) {
          if (gone.some(sameBinding(machine))) yield* stopForwarding(machine);
        }
        // Asked of the node again once they are stopped: a machine Mesh Core pairs again by
        // then keeps its binding and its data.
        const stillGone = yield* unpairedBindings;
        const chosen = (binding: MeshBinding) =>
          gone.some(sameBinding(binding)) &&
          stillGone.some(sameBinding(binding)) &&
          confirmedIn(expected)(binding);
        // A removal still to finish stays listed and is tried again: the reset is acknowledged.
        yield* forgetBindings(chosen).pipe(
          Effect.catchTags({
            PlatformEnvironmentRemovalError: (error) =>
              warnRarely("A Mesh removal after the state reset did not finish yet", error),
          }),
        );
      }),
    );
    yield* call(() => native.acknowledgeStateReset());
  }, settledPairings);

  // The permit is kept until the pairing is stored or has failed, not only until the confirm
  // returns: Mesh Core stores it when the server acknowledges, after the call. The follower keeps
  // it, apart, so the user's confirm answers once the confirm itself has, and no interruption of
  // the command lets it go early.
  const confirmPairing: MeshFollower["confirmPairing"] = Effect.fn("mobile.mesh.confirmPairing")(
    function* (requestId) {
      const confirmed = yield* Deferred.make<void, MeshNativeCallError>();
      const confirming = yield* Effect.forkIn(
        pairingGate
          .withPermits(1)(
            Effect.uninterruptible(
              call(() => native.pairConfirm(requestId)).pipe(
                Effect.onExit((exit) => Deferred.done(confirmed, exit)),
              ),
            ).pipe(
              Effect.andThen(
                Effect.promise((signal) => native.pairingSettled(requestId, signal)).pipe(
                  // Paired again after refusing this phone: asked again now, whether or not
                  // the pairing sheet is still there to ask.
                  Effect.flatMap((paired) =>
                    paired === null
                      ? Effect.void
                      : Effect.gen(function* () {
                          // Not refused: followed if no loop runs (a Retry that cleared the
                          // refusal just before leaves none), checked under the loop lock.
                          if ((yield* routeOf(paired)).verdict?._tag !== "denied") {
                            return yield* startLoop(paired, yield* nameOf(paired), "missing");
                          }
                          // Unsettled first: in the background the retry waits for the next
                          // foreground, which keeps a settled refusal otherwise.
                          yield* toggle(settled, paired, false);
                          recheck.add(paired);
                          yield* retryMachine(paired);
                        }),
                  ),
                  Effect.ignoreCause,
                ),
              ),
              Effect.ignore,
            ),
          )
          // Ended before the confirm ran (the follower closing): the command ends too.
          .pipe(Effect.ensuring(Deferred.interrupt(confirmed))),
        scope,
      );
      // A fiber that ended before it ran (the follower closing as it was forked) never reached
      // its `ensuring`: the command ends with it all the same.
      return yield* Deferred.await(confirmed).pipe(
        Effect.raceFirst(
          Fiber.await(confirming).pipe(
            Effect.andThen(Deferred.interrupt(confirmed)),
            Effect.andThen(Deferred.await(confirmed)),
          ),
        ),
      );
    },
  );

  const start: MeshFollower["start"] = Effect.gen(function* () {
    // Asked of the node, not taken from what this process last saw: it may have closed since.
    if (forwardedDial !== undefined) {
      const closed = yield* call(() => native.identity()).pipe(
        Effect.as(false),
        Effect.catch((error) => Effect.succeed(isNodeClosed(error))),
      );
      if (closed) yield* closedSinceOpen;
    }
    if ((yield* ensureStarted) === undefined) {
      return yield* new MeshNativeCallError({ code: startFailure ?? "internal" });
    }
    // Opening the node leaves it on or off as it was: only `turnOn` turns Mesh on.
    yield* followAll;
    yield* settleLater;
  }).pipe(Effect.withSpan("mobile.mesh.start"));

  const hasMachines: MeshFollower["hasMachines"] = Effect.gen(function* () {
    yield* requireSeeded;
    if ((yield* Ref.get(document)).machines.length > 0) return true;
    if ((yield* Ref.get(pairedNames)).size > 0) return true;
    return (yield* SubscriptionRef.get(pending)).size > 0;
  });

  return {
    forget,
    setEnabled,
    retry,
    forgetPaired,
    forgetRetired,
    retryMachine,
    handOver,
    turnOff,
    turnOn,
    resetTargets,
    resetIdentity,
    stateResetTargets,
    acknowledgeStateReset,
    confirmPairing,
    start,
    pending,
    stored,
    forgetting,
    denied,
    hasMachines,
  } satisfies MeshFollower;
});
