import {
  type ConnectionBlockedError,
  EnvironmentRegistry,
  type EnvironmentNotRegisteredError,
} from "@noli/client-runtime/connection";
import type { ConnectionPersistenceError } from "@noli/client-runtime/platform";
import type { EnvironmentId } from "@noli/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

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
import type {
  MeshMachineStore,
  MeshMachineStoreError,
  MeshMachinesDocument,
  StoredMachine,
} from "./store";

/** The native module's surface the follower uses (`apps/mobile/modules/noli-mesh`). */
export interface MeshNative {
  readonly start: () => Promise<{ readonly forwardedDial: boolean }>;
  readonly forget: (instanceId: string) => Promise<void>;
  /** Each status snapshot's paired machines; returns the unsubscribe. */
  readonly onPairedMachines: (
    listener: (machines: ReadonlyArray<PairedMachine>) => void,
  ) => () => void;
  readonly bind: (instanceId: string) => Promise<{ readonly port: number }>;
  readonly setForwarding: (instanceId: string, forwarding: boolean) => Promise<unknown>;
  readonly lifecycle: () => Promise<MeshLifecycle>;
  readonly onLifecycle: (listener: (event: MeshLifecycle) => void) => () => void;
  readonly onMachineChanged: (listener: (event: MachineEvent) => void) => () => void;
  readonly waitReady: (instanceId: string, timeoutMs: number) => Promise<void>;
  readonly session: (instanceId: string, body: string) => Promise<ExchangeAnswer>;
  readonly descriptor: (instanceId: string) => Promise<ExchangeAnswer>;
}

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

/** A native Mesh call failed, with the module's error code. */
export class MeshNativeCallError extends Schema.TaggedError<MeshNativeCallError>()(
  "MeshNativeCallError",
  { code: Schema.String },
) {}

const isNativeCallError = Schema.is(MeshNativeCallError);

const call = <A>(run: () => Promise<A>): Effect.Effect<A, MeshNativeCallError> =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new MeshNativeCallError({ code: codeOf(error) }),
  });

/** How one turn of a machine's loop ended. */
type Step =
  | { readonly _tag: "again"; readonly after: "refresh" | "backoff" | "now" }
  /** A verdict: nothing more until a retry or the next foreground. */
  | { readonly _tag: "settled" }
  /** Mesh Core does not pair it now, or the node is not running: the next status change asks again. */
  | { readonly _tag: "idle" };

type MachineEvent = { readonly instanceId: string; readonly port: number; readonly reason: string };
type PairedMachine = { readonly instanceId: string; readonly name: string };

// Failures after which the native transport withheld the guard (its listener refuses): the
// machine is suspended. Any other failure (unreachable, a timeout, busy) changes nothing natively.
const WITHHELD = new Set(["protocol", "too_large"]);

export interface MeshFollower {
  /** Forget: the machine's registration and its cached data, drafts and outbox go. */
  readonly forget: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<void, MeshNativeCallError | MeshMachineStoreError>;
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
}

export class MeshFollowerService extends Context.Service<MeshFollowerService, MeshFollower>()(
  "@noli/mobile/connection/mesh/follower/MeshFollowerService",
) {}

const toMillis = (input: Duration.Input) => Duration.toMillis(Duration.fromInputUnsafe(input));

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
  const routes = yield* Ref.make<ReadonlyMap<string, MachineRoute>>(new Map());
  const foreground = yield* Ref.make(false);
  /** The newest lifecycle epoch handled: an older event or snapshot is stale. */
  const epoch = yield* Ref.make(-1n);
  /** Machines whose loop ended on a verdict: only a retry or the next foreground asks them again. */
  const settled = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines whose descriptor was read this foreground: their stored binding is current. */
  const verified = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines forwarding now: a transient failure leaves them as they are. */
  const live = yield* Ref.make<ReadonlySet<string>>(new Set());
  const pairedNames = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const loops = yield* FiberMap.make<string>();
  const applyLock = yield* Semaphore.make(1);
  /** Done once the stored machines are loaded: commands wait for it, so none acts on an empty list. */
  const loaded = yield* Deferred.make<void>();
  /** Whether the linked Mesh Core has the forwarded dial, once a started node has said. */
  let forwardedDial: boolean | undefined;
  /** Whether the stored machines are seeded: a locked phone's cold start reads them again later. */
  let seeded = false;

  const toggle = (ref: Ref.Ref<ReadonlySet<string>>, instanceId: string, member: boolean) =>
    Ref.update(ref, (all) => {
      const next = new Set(all);
      if (member) next.add(instanceId);
      else next.delete(instanceId);
      return next;
    });

  /** Opens the node if it is not (start is idempotent), and learns what its Mesh Core can do. */
  const ensureStarted = Effect.gen(function* () {
    if (forwardedDial === undefined) {
      const started = yield* call(() => native.start()).pipe(Effect.option);
      if (Option.isSome(started)) forwardedDial = started.value.forwardedDial;
    }
    return forwardedDial;
  });

  const routeOf = (instanceId: string) =>
    Ref.get(routes).pipe(Effect.map((all) => all.get(instanceId) ?? EMPTY_ROUTE));
  const setRoute = (instanceId: string, change: (route: MachineRoute) => MachineRoute) =>
    Ref.update(routes, (all) =>
      new Map(all).set(instanceId, change(all.get(instanceId) ?? EMPTY_ROUTE)),
    );

  /** Applies the whole snapshot: every stored machine and retired binding, nothing else. */
  const apply = applyLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(document);
      const all = yield* Ref.get(routes);
      yield* registry.reconcilePlatform([
        ...current.machines.map((machine) =>
          machineRegistration(machine, all.get(machine.instanceId) ?? EMPTY_ROUTE),
        ),
        ...current.retired.map(retiredRegistration),
      ]);
    }),
  );

  const machineFor = (instanceId: string) =>
    Ref.get(document).pipe(
      Effect.map((current) =>
        current.machines.find((machine) => machine.instanceId === instanceId),
      ),
    );

  const suspend = (environmentId: EnvironmentId, suspended: boolean) =>
    registry.setPlatformSuspended(environmentId, suspended).pipe(Effect.ignore);

  const saveLock = yield* Semaphore.make(1);
  /** Saved and published in one step, in order, that an interruption cannot split. */
  const saveDocument = (transform: (current: MeshMachinesDocument) => MeshMachinesDocument) =>
    saveLock.withPermits(1)(
      store.update(transform).pipe(
        Effect.tap((next) => Ref.set(document, next)),
        Effect.uninterruptible,
      ),
    );

  /**
   * The registration is suspended (offline), then the listener refuses: the entry is never
   * connectable while its listener refuses.
   */
  const stopForwarding = Effect.fn("mobile.mesh.stopForwarding")(function* (
    machine: StoredMachine,
  ) {
    yield* toggle(live, machine.instanceId, false);
    yield* suspend(machine.environmentId, true);
    yield* call(() => native.setForwarding(machine.instanceId, false)).pipe(Effect.ignore);
  });

  /** Binds the machine's listener if it has no port; true once it has one. */
  const ensureBound = Effect.fn("mobile.mesh.ensureBound")(function* (instanceId: string) {
    if ((yield* routeOf(instanceId)).port > 0) return true;
    return yield* rebind(instanceId);
  });

  const rebind = Effect.fn("mobile.mesh.rebind")(function* (instanceId: string) {
    const listener = yield* call(() => native.bind(instanceId)).pipe(Effect.option);
    const port = Option.match(listener, { onNone: () => 0, onSome: (bound) => bound.port });
    yield* setRoute(instanceId, (route) => ({ ...route, port }));
    if (port === 0) yield* Effect.logWarning("Could not bind a Mesh listener", { instanceId });
    return port > 0;
  });

  /**
   * Reads the machine's descriptor (through `exchange()`, so a refusing listener does not matter)
   * and stores its binding. A new machine is learned; a machine whose environment id changed keeps
   * its earlier binding, retired and suspended until the user acknowledges it; a machine whose
   * earlier environment came back takes it over again. Two machines never share an environment id.
   */
  const learn = Effect.fn("mobile.mesh.learnMachine")(function* (instanceId: string, name: string) {
    const descriptor = readDescriptor(yield* call(() => native.descriptor(instanceId)));
    if (Option.isNone(descriptor)) return false;
    const { environmentId } = descriptor.value;
    const label = descriptor.value.label || name;
    const current = yield* Ref.get(document);
    const known = current.machines.find((machine) => machine.instanceId === instanceId);
    if (known !== undefined && known.environmentId === environmentId) {
      if (known.label !== label) {
        yield* saveDocument((latest) => ({
          ...latest,
          machines: latest.machines.map((machine) =>
            machine.instanceId === instanceId ? { ...machine, label } : machine,
          ),
        }));
        yield* apply;
      }
      return true;
    }
    if (
      current.machines.some(
        (machine) => machine.instanceId !== instanceId && machine.environmentId === environmentId,
      )
    ) {
      yield* Effect.logWarning("Two paired machines report one environment id", { instanceId });
      return false;
    }
    if (known !== undefined) {
      // The live binding is retired: it must never connect again, and a seed's suspension does
      // not reach an entry that already exists, so it is suspended before it changes.
      yield* stopForwarding(known);
      yield* setRoute(instanceId, (route) => ({ ...route, token: "", verdict: null }));
    }
    yield* saveDocument((latest) => {
      const previous = latest.machines.find((machine) => machine.instanceId === instanceId);
      // An environment that comes back (here, or under a machine paired again with a new
      // identity) is taken over by the live machine: its data stays, and it is never held twice.
      const retired = latest.retired.filter((binding) => binding.environmentId !== environmentId);
      return {
        machines: [
          ...latest.machines.filter((machine) => machine.instanceId !== instanceId),
          { instanceId, environmentId, label, enabled: previous?.enabled ?? true },
        ],
        retired:
          previous !== undefined && previous.environmentId !== environmentId
            ? [
                ...retired,
                { instanceId, environmentId: previous.environmentId, label: previous.label },
              ]
            : retired,
      };
    });
    yield* ensureBound(instanceId);
    yield* apply;
    const learned = yield* machineFor(instanceId);
    if (learned !== undefined && !learned.enabled) {
      yield* registry.setEnabled(learned.environmentId, false).pipe(Effect.ignore);
    }
    return true;
  });

  /** Records a verdict: the machine stays registered and blocked, which alone keeps it disconnected. */
  const settle = Effect.fn("mobile.mesh.settle")(function* (
    machine: StoredMachine,
    verdict: Verdict,
  ) {
    // The verdict blocks the entry first, so it is never connectable while its listener refuses.
    yield* toggle(live, machine.instanceId, false);
    yield* setRoute(machine.instanceId, (route) => ({ ...route, verdict }));
    yield* apply;
    yield* call(() => native.setForwarding(machine.instanceId, false)).pipe(Effect.ignore);
    yield* suspend(machine.environmentId, false);
    return { _tag: "settled" } satisfies Step as Step;
  });

  /**
   * No session now. A machine that forwards keeps forwarding through a transient failure, as its
   * listener does; otherwise its listener refuses and it is suspended until a fresh session.
   */
  const offline = Effect.fn("mobile.mesh.offline")(function* (
    machine: StoredMachine,
    transient: boolean,
  ) {
    if (!(transient && (yield* Ref.get(live)).has(machine.instanceId)))
      yield* stopForwarding(machine);
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /** Mesh Core does not pair it now, or its node is not running: nothing until a status change. */
  const idle = Effect.fn("mobile.mesh.idle")(function* (instanceId: string) {
    const machine = yield* machineFor(instanceId);
    if (machine !== undefined) yield* stopForwarding(machine);
    return { _tag: "idle" } satisfies Step as Step;
  });

  const IDLE = new Set(["not_paired", "not_started", "state"]);

  /** One turn: ready, bound, a current binding, a fresh session, then forwarding and the end of the suspension. */
  // Untraced, like the registry's own repeated path: a turn runs every refresh, per machine.
  const turn = Effect.fnUntraced(function* (instanceId: string, name: string) {
    const ready = yield* call(() => native.waitReady(instanceId, 60_000)).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.code)),
    );
    if (ready === "cancelled") return { _tag: "idle" } satisfies Step as Step;
    if (ready !== null && IDLE.has(ready)) return yield* idle(instanceId);
    if (ready !== null) return { _tag: "again", after: "backoff" } satisfies Step as Step;

    if (
      !(yield* Ref.get(verified)).has(instanceId) ||
      (yield* machineFor(instanceId)) === undefined
    ) {
      const learned = yield* learn(instanceId, name).pipe(
        Effect.catch((error) =>
          isNativeCallError(error) ? Effect.succeed(error.code) : Effect.succeed("store"),
        ),
      );
      if (learned !== true) {
        // No current binding, so no session. The descriptor read fails as a session would: a
        // machine that refused this phone is denied, one Mesh Core does not reach waits for status.
        const stored = yield* machineFor(instanceId);
        if (learned === "denied") {
          if (stored !== undefined) return yield* settle(stored, { _tag: "denied" });
          return { _tag: "settled" } satisfies Step as Step;
        }
        if (learned === "cancelled") return { _tag: "idle" } satisfies Step as Step;
        if (typeof learned === "string" && IDLE.has(learned)) return yield* idle(instanceId);
        if (stored !== undefined) return yield* offline(stored, true);
        return { _tag: "again", after: "backoff" } satisfies Step as Step;
      }
      yield* toggle(verified, instanceId, true);
    }
    const machine = yield* machineFor(instanceId);
    if (machine === undefined) return { _tag: "again", after: "backoff" } satisfies Step as Step;
    if (!(yield* ensureBound(instanceId))) return yield* offline(machine, false);

    const answer = yield* call(() => native.session(instanceId, body)).pipe(
      Effect.map(readSessionAnswer),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (isNativeCallError(answer)) {
      if (answer.code === "denied") return yield* settle(machine, { _tag: "denied" });
      if (answer.code === "cancelled") return { _tag: "idle" } satisfies Step as Step;
      if (IDLE.has(answer.code)) return yield* idle(instanceId);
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
    const dial = yield* ensureStarted;
    if (dial === undefined) return yield* offline(machine, true);
    if (!dial) return yield* settle(machine, { _tag: "noForwardedDial" });

    const route = yield* routeOf(instanceId);
    if (route.token !== "" && route.token !== answer.token) {
      // A new session token means the machine's server restarted: its environment may be new.
      yield* toggle(verified, instanceId, false);
      return { _tag: "again", after: "now" } satisfies Step as Step;
    }
    const wasLive = (yield* Ref.get(live)).has(instanceId);
    // Suspended until the listener forwards: clearing a verdict must not let it connect early.
    if (!wasLive) yield* suspend(machine.environmentId, true);
    yield* setRoute(instanceId, (current) => ({ ...current, token: answer.token, verdict: null }));
    yield* apply;
    const forwarding = yield* call(() => native.setForwarding(instanceId, true)).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.code)),
    );
    if (forwarding === null) {
      yield* toggle(live, instanceId, true);
      if (!wasLive) yield* suspend(machine.environmentId, false);
      return { _tag: "again", after: "refresh" } satisfies Step as Step;
    }
    if (forwarding === "unsupported") return yield* settle(machine, { _tag: "noForwardedDial" });
    yield* stopForwarding(machine);
    if (forwarding === "bind_failed" || forwarding === "state") {
      if (yield* rebind(instanceId)) {
        yield* apply;
        return { _tag: "again", after: "now" } satisfies Step as Step;
      }
    }
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /** A machine's loop while the app is in the foreground. */
  // Untraced: it runs for as long as the app is in the foreground.
  const follow = Effect.fnUntraced(function* (instanceId: string, name: string) {
    let backoffMs = initialBackoffMs;
    while (true) {
      const step = yield* turn(instanceId, name);
      if (step._tag === "settled") {
        yield* toggle(settled, instanceId, true);
        return;
      }
      if (step._tag === "idle") return;
      if (step.after === "refresh") {
        backoffMs = initialBackoffMs;
        yield* Effect.sleep(Duration.millis(refreshMs));
      } else if (step.after === "backoff") {
        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
      }
    }
  });

  const startLoop = Effect.fn("mobile.mesh.startLoop")(function* (
    instanceId: string,
    name: string,
  ) {
    if (!(yield* Ref.get(foreground))) return;
    // A machine the user switched off is left alone: no sessions, and its listener refuses.
    if ((yield* machineFor(instanceId))?.enabled === false) return;
    yield* toggle(settled, instanceId, false);
    yield* FiberMap.run(
      loops,
      instanceId,
      follow(instanceId, name).pipe(
        Effect.tapCause((cause) => Effect.logError("A Mesh machine's loop failed", cause)),
      ),
    );
  });

  const nameOf = Effect.fn("mobile.mesh.nameOf")(function* (instanceId: string) {
    const machine = yield* machineFor(instanceId);
    return machine?.label ?? (yield* Ref.get(pairedNames)).get(instanceId) ?? "";
  });

  /** Whether a lifecycle report is newer than every one handled; records it if so. */
  const fresh = (event: MeshLifecycle) =>
    Ref.modify(epoch, (last) => {
      const next = BigInt(event.epoch);
      return next > last ? [true, next] : [false, last];
    });

  const onForeground = Effect.fn("mobile.mesh.onForeground")(function* (event: MeshLifecycle) {
    if (!seeded) seeded = yield* seed;
    yield* Ref.set(foreground, true);
    yield* Ref.set(settled, new Set());
    yield* Ref.set(verified, new Set());
    for (const listener of event.listeners) {
      yield* setRoute(listener.instanceId, (route) => ({ ...route, port: listener.port }));
    }
    yield* apply;
    yield* ensureStarted;
    const current = yield* Ref.get(document);
    const ids = new Set([
      ...current.machines.map((machine) => machine.instanceId),
      ...(yield* Ref.get(pairedNames)).keys(),
    ]);
    for (const instanceId of ids) yield* startLoop(instanceId, yield* nameOf(instanceId));
  });

  const onBackground = Effect.gen(function* () {
    yield* Ref.set(foreground, false);
    yield* FiberMap.clear(loops);
    // The native background already made every listener refuse and closed its connections.
    yield* Ref.set(live, new Set());
    const current = yield* Ref.get(document);
    for (const machine of current.machines) yield* suspend(machine.environmentId, true);
  });

  const onLifecycle = Effect.fn("mobile.mesh.onLifecycle")(function* (event: MeshLifecycle) {
    if (!(yield* fresh(event))) return;
    if (event.phase === "foreground") yield* onForeground(event);
    else yield* onBackground;
  });

  const onMachineChanged = Effect.fn("mobile.mesh.onMachineChanged")(function* (
    event: MachineEvent,
  ) {
    const machine = yield* machineFor(event.instanceId);
    if (machine === undefined) return;
    // Hints of what the transport already did (its listener refuses now): suspend, then let a
    // fresh session decide.
    yield* stopForwarding(machine);
    if (event.reason === "unbound") {
      yield* rebind(event.instanceId);
      yield* apply;
    }
    yield* startLoop(event.instanceId, machine.label);
  });

  const onPairedMachines = Effect.fn("mobile.mesh.onPairedMachines")(function* (
    paired: ReadonlyArray<PairedMachine>,
  ) {
    const before = yield* Ref.get(pairedNames);
    yield* Ref.set(
      pairedNames,
      new Map(paired.map((machine) => [machine.instanceId, machine.name])),
    );
    const present = new Set(paired.map((machine) => machine.instanceId));
    for (const instanceId of before.keys()) {
      if (!present.has(instanceId)) yield* FiberMap.remove(loops, instanceId);
    }
    // A stored machine Mesh Core no longer pairs keeps its binding, suspended, until Forget.
    for (const machine of (yield* Ref.get(document)).machines) {
      if (present.has(machine.instanceId)) continue;
      yield* FiberMap.remove(loops, machine.instanceId);
      yield* stopForwarding(machine);
    }
    const done = yield* Ref.get(settled);
    for (const machine of paired) {
      if (done.has(machine.instanceId)) continue;
      if (yield* FiberMap.has(loops, machine.instanceId)) continue;
      yield* startLoop(machine.instanceId, machine.name);
    }
  });

  type Event =
    | { readonly _tag: "lifecycle"; readonly event: MeshLifecycle }
    | { readonly _tag: "machine"; readonly event: MachineEvent }
    | { readonly _tag: "paired"; readonly machines: ReadonlyArray<PairedMachine> };

  // Subscribed before the current lifecycle is read, and read into the same queue: no transition
  // falls between the two, and a stale report is dropped by its epoch.
  const events = Stream.callback<Event>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const offer = (event: Event) => Queue.offerUnsafe(queue, event);
        const stops = [
          native.onLifecycle((event) => offer({ _tag: "lifecycle", event })),
          native.onMachineChanged((event) => offer({ _tag: "machine", event })),
          native.onPairedMachines((machines) => offer({ _tag: "paired", machines })),
        ];
        native.lifecycle().then(
          (event) => offer({ _tag: "lifecycle", event }),
          () => undefined,
        );
        return () => stops.forEach((stop) => stop());
      }),
      (stop) => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  );

  const handle = (event: Event) => {
    switch (event._tag) {
      case "lifecycle":
        return onLifecycle(event.event);
      case "machine":
        return onMachineChanged(event.event);
      case "paired":
        return onPairedMachines(event.machines);
    }
  };

  /** The stored machines, or none if they cannot be read now (a locked phone, say). */
  const readStored = store.read.pipe(
    Effect.retry({ times: 2, schedule: Schedule.exponential("500 millis") }),
    Effect.asSome,
    Effect.catch((error) =>
      Effect.logWarning("Could not read the stored Mesh machines", error).pipe(
        Effect.as(Option.none<MeshMachinesDocument>()),
      ),
    ),
  );

  /** Registers what was stored, suspended, with the user's switch. False if it could not be read. */
  const seed = Effect.gen(function* () {
    const stored = yield* readStored;
    if (Option.isNone(stored)) return false;
    yield* Ref.set(document, stored.value);
    for (const machine of stored.value.machines) yield* rebind(machine.instanceId);
    yield* apply;
    for (const machine of stored.value.machines) {
      if (!machine.enabled) {
        yield* registry.setEnabled(machine.environmentId, false).pipe(Effect.ignore);
      }
    }
    return true;
  });

  const startup = Effect.gen(function* () {
    // Seed first, from what was stored: cached threads show before the node is even open.
    seeded = yield* seed;
    // Commands wait for this: they act on the seeded machines, never on an empty list.
    yield* Deferred.succeed(loaded, undefined);
    yield* ensureStarted;
    yield* Stream.runForEach(events, handle).pipe(
      Effect.tapCause((cause) => Effect.logError("The Mesh route follower stopped", cause)),
      Effect.forkScoped,
    );
  });
  yield* startup.pipe(
    Effect.tapCause((cause) => Effect.logError("The Mesh route follower did not start", cause)),
    Effect.forkScoped,
  );

  const byEnvironment = (environmentId: EnvironmentId) =>
    Deferred.await(loaded).pipe(
      Effect.andThen(Ref.get(document)),
      Effect.map((current) => ({
        machine: current.machines.find((machine) => machine.environmentId === environmentId),
        retired: current.retired.find((binding) => binding.environmentId === environmentId),
      })),
    );

  const forget: MeshFollower["forget"] = Effect.fn("mobile.mesh.forget")(function* (environmentId) {
    const { machine, retired } = yield* byEnvironment(environmentId);
    if (machine !== undefined) {
      // Mesh Core forgets it first: a pairing left there would come back with the next status.
      // One it no longer pairs (`not_paired`) is forgotten here all the same.
      yield* call(() => native.forget(machine.instanceId)).pipe(
        Effect.catchIf(
          (error) => error.code === "not_paired",
          () => Effect.void,
        ),
      );
      yield* FiberMap.remove(loops, machine.instanceId);
      yield* toggle(live, machine.instanceId, false);
    }
    if (machine === undefined && retired === undefined) return;
    // Only the record named goes: a machine by its instance, or else the retired binding.
    yield* saveDocument((current) =>
      machine !== undefined
        ? {
            ...current,
            machines: current.machines.filter((other) => other.instanceId !== machine.instanceId),
          }
        : {
            ...current,
            retired: current.retired.filter((other) => other.environmentId !== environmentId),
          },
    );
    yield* apply;
  });

  const setEnabled: MeshFollower["setEnabled"] = Effect.fn("mobile.mesh.setEnabled")(
    function* (environmentId, enabled) {
      yield* Deferred.await(loaded);
      const before = (yield* byEnvironment(environmentId)).machine;
      if (before !== undefined && before.enabled !== enabled) {
        yield* saveDocument((current) => ({
          ...current,
          machines: current.machines.map((machine) =>
            machine.environmentId === environmentId ? { ...machine, enabled } : machine,
          ),
        }));
      }
      const { machine } = yield* byEnvironment(environmentId);
      // Off: the listener refuses and the entry is suspended, so switching it on again connects
      // nothing before a fresh session lets the listener forward.
      if (machine !== undefined && !enabled) {
        yield* FiberMap.remove(loops, machine.instanceId);
        yield* stopForwarding(machine);
      }
      yield* registry.setEnabled(environmentId, enabled);
      if (machine !== undefined && enabled) yield* startLoop(machine.instanceId, machine.label);
    },
  );

  const retry: MeshFollower["retry"] = Effect.fn("mobile.mesh.retry")(function* (environmentId) {
    const { machine } = yield* byEnvironment(environmentId);
    if (machine !== undefined) {
      yield* ensureStarted;
      yield* startLoop(machine.instanceId, machine.label);
    }
    yield* registry.retryNow(environmentId);
  });

  return { forget, setEnabled, retry } satisfies MeshFollower;
});
