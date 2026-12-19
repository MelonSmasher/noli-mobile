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
  /** The longest pause between retries after a failure that is not a verdict. */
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
  /** A fresh session for the machine, then a reconnect. */
  readonly retry: (environmentId: EnvironmentId) => Effect.Effect<void>;
}

export class MeshFollowerService extends Context.Service<MeshFollowerService, MeshFollower>()(
  "@noli/mobile/connection/mesh/follower/MeshFollowerService",
) {}

const toMillis = (input: Duration.Input) => Duration.toMillis(Duration.fromInputUnsafe(input));

/**
 * The Mesh route follower (section 5.2 of .noli-port/PORT-PLAN.md). One per process. It keeps the
 * paired machines' registrations and applies each complete snapshot to the registry itself, and
 * for each machine, while the app is in the foreground: wait until it is reachable, open a fresh
 * session, and only then let its listener forward and end its suspension.
 */
export const make = Effect.fn("mobile.mesh.makeFollower")(function* (options: MeshFollowerOptions) {
  const native = yield* MeshNativeClient;
  const store = yield* MeshMachineStoreService;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const refreshMs = toMillis(options.refreshEvery ?? "20 seconds");
  const maxBackoffMs = toMillis(options.maxBackoff ?? "30 seconds");
  const body = sessionRequestBody(options.clientVersion);

  const document = yield* Ref.make<MeshMachinesDocument>({ machines: [], retired: [] });
  const routes = yield* Ref.make<ReadonlyMap<string, MachineRoute>>(new Map());
  const foreground = yield* Ref.make(false);
  /** Machines whose loop ended on a verdict: only a retry or the next foreground asks them again. */
  const settled = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** Machines forwarding now: a transient failure leaves them as they are. */
  const live = yield* Ref.make<ReadonlySet<string>>(new Set());
  const loops = yield* FiberMap.make<string>();
  const applyLock = yield* Semaphore.make(1);
  /** Done once the stored machines are loaded: commands wait for it, so none acts on an empty list. */
  const loaded = yield* Deferred.make<void>();
  /** Whether the linked Mesh Core has the forwarded dial, once the node has told us. */
  let forwardedDial: boolean | undefined;

  const setLive = (instanceId: string, forwarding: boolean) =>
    Ref.update(live, (all) => {
      const next = new Set(all);
      if (forwarding) next.add(instanceId);
      else next.delete(instanceId);
      return next;
    });

  const hasForwardedDial = Effect.gen(function* () {
    if (forwardedDial === undefined) {
      const started = yield* call(() => native.start()).pipe(Effect.option);
      if (Option.isSome(started)) forwardedDial = started.value.forwardedDial;
    }
    return forwardedDial === true;
  });

  const setRoute = (instanceId: string, change: (route: MachineRoute) => MachineRoute) =>
    Ref.update(routes, (all) => {
      const next = new Map(all);
      next.set(instanceId, change(all.get(instanceId) ?? { port: 0, token: "", verdict: null }));
      return next;
    });

  /** Applies the whole snapshot: every stored machine and retired binding, nothing else. */
  const apply = applyLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(document);
      const all = yield* Ref.get(routes);
      yield* registry.reconcilePlatform([
        ...current.machines.map((machine) =>
          machineRegistration(
            machine,
            all.get(machine.instanceId) ?? { port: 0, token: "", verdict: null },
          ),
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

  const saveDocument = (transform: (current: MeshMachinesDocument) => MeshMachinesDocument) =>
    store.update(transform).pipe(Effect.tap((next) => Ref.set(document, next)));

  const bind = (instanceId: string) =>
    call(() => native.bind(instanceId)).pipe(
      Effect.flatMap((listener) =>
        setRoute(instanceId, (route) => ({ ...route, port: listener.port })),
      ),
      Effect.catch((error) =>
        Effect.logWarning("Could not bind a Mesh listener", { instanceId, code: error.code }),
      ),
    );

  /**
   * A paired machine the follower does not store yet: its descriptor gives the environment id a
   * registration needs (read through `exchange()`, so a refusing listener does not matter).
   * A stored machine whose descriptor reports another environment id keeps its earlier binding,
   * retired and suspended until the user acknowledges it.
   */
  const learn = Effect.fn("mobile.mesh.learnMachine")(function* (instanceId: string, name: string) {
    const answer = yield* call(() => native.descriptor(instanceId));
    const descriptor = readDescriptor(answer);
    if (Option.isNone(descriptor)) return false;
    const { environmentId } = descriptor.value;
    const label = descriptor.value.label || name;
    const known = yield* machineFor(instanceId);
    if (known !== undefined && known.environmentId === environmentId && known.label === label) {
      return true;
    }
    yield* saveDocument((current) => {
      const previous = current.machines.find((machine) => machine.instanceId === instanceId);
      const machine: StoredMachine = {
        instanceId,
        environmentId,
        label,
        enabled: previous?.enabled ?? true,
      };
      const retired =
        previous !== undefined && previous.environmentId !== environmentId
          ? [
              ...current.retired,
              {
                instanceId,
                environmentId: previous.environmentId,
                label: previous.label,
              },
            ]
          : current.retired;
      return {
        machines: [...current.machines.filter((other) => other.instanceId !== instanceId), machine],
        retired,
      };
    });
    if (known === undefined) yield* bind(instanceId);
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
    yield* setLive(machine.instanceId, false);
    yield* call(() => native.setForwarding(machine.instanceId, false)).pipe(Effect.ignore);
    yield* setRoute(machine.instanceId, (route) => ({ ...route, verdict }));
    yield* apply;
    yield* suspend(machine.environmentId, false);
    return { _tag: "settled" } satisfies Step as Step;
  });

  /**
   * No session now. A machine that forwards keeps forwarding through a transient failure, as its
   * listener does; otherwise it is suspended (offline) until a fresh session. Asked again later.
   */
  const offline = Effect.fn("mobile.mesh.offline")(function* (
    machine: StoredMachine,
    transient: boolean,
  ) {
    const forwarding = (yield* Ref.get(live)).has(machine.instanceId);
    if (!(transient && forwarding)) {
      yield* setLive(machine.instanceId, false);
      yield* suspend(machine.environmentId, true);
    }
    return { _tag: "again", after: "backoff" } satisfies Step as Step;
  });

  /** One turn: ready, a fresh session, then forwarding and the end of the suspension. */
  const turn = Effect.fn("mobile.mesh.turn")(function* (
    instanceId: string,
    name: string,
    first: boolean,
  ) {
    const ready = yield* call(() => native.waitReady(instanceId, 60_000)).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.code)),
    );
    if (
      ready === "not_paired" ||
      ready === "not_started" ||
      ready === "state" ||
      ready === "cancelled"
    ) {
      return { _tag: "idle" } satisfies Step as Step;
    }
    if (ready !== null) return { _tag: "again", after: "backoff" } satisfies Step as Step;

    if (first || (yield* machineFor(instanceId)) === undefined) {
      const learned = yield* learn(instanceId, name).pipe(Effect.orElseSucceed(() => false));
      if (!learned) return { _tag: "again", after: "backoff" } satisfies Step as Step;
    }
    const machine = yield* machineFor(instanceId);
    if (machine === undefined) return { _tag: "again", after: "backoff" } satisfies Step as Step;

    const answer = yield* call(() => native.session(instanceId, body)).pipe(
      Effect.map(readSessionAnswer),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (isNativeCallError(answer)) {
      switch (answer.code) {
        case "denied":
          return yield* settle(machine, { _tag: "denied" });
        case "cancelled":
        case "not_paired":
        case "not_started":
          return { _tag: "idle" } satisfies Step as Step;
        default:
          return yield* offline(machine, !WITHHELD.has(answer.code));
      }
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
        // The native transport withheld the guard on this answer: the listener refuses now.
        return yield* offline(machine, false);
      case "granted":
        break;
    }
    if (!(yield* hasForwardedDial)) {
      // This build's Mesh Core has no forwarded dial: the listener must keep refusing.
      return yield* settle(machine, { _tag: "noForwardedDial" });
    }
    yield* setRoute(instanceId, (route) => ({ ...route, token: answer.token, verdict: null }));
    yield* apply;
    const forwarding = yield* call(() => native.setForwarding(instanceId, true)).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.code)),
    );
    switch (forwarding) {
      case null:
        yield* setLive(instanceId, true);
        yield* suspend(machine.environmentId, false);
        return { _tag: "again", after: "refresh" } satisfies Step as Step;
      case "unsupported":
        return yield* settle(machine, { _tag: "noForwardedDial" });
      case "bind_failed":
        yield* bind(instanceId);
        yield* apply;
        return { _tag: "again", after: "now" } satisfies Step as Step;
      default:
        return yield* offline(machine, false);
    }
  });

  /** A machine's loop while the app is in the foreground. */
  const follow = Effect.fn("mobile.mesh.follow")(function* (instanceId: string, name: string) {
    let first = true;
    let backoffMs = 1_000;
    while (true) {
      const step = yield* turn(instanceId, name, first);
      first = false;
      if (step._tag === "settled") {
        yield* Ref.update(settled, (all) => new Set(all).add(instanceId));
        return;
      }
      if (step._tag === "idle") return;
      if (step.after === "refresh") {
        backoffMs = 1_000;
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
    yield* Ref.update(settled, (all) => {
      const next = new Set(all);
      next.delete(instanceId);
      return next;
    });
    yield* FiberMap.run(loops, instanceId, follow(instanceId, name));
  });

  const pairedNames = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const nameOf = Effect.fn("mobile.mesh.nameOf")(function* (instanceId: string) {
    const machine = yield* machineFor(instanceId);
    return machine?.label ?? (yield* Ref.get(pairedNames)).get(instanceId) ?? "";
  });

  const onForeground = Effect.fn("mobile.mesh.onForeground")(function* (event: MeshLifecycle) {
    yield* Ref.set(foreground, true);
    yield* Ref.set(settled, new Set());
    for (const listener of event.listeners) {
      yield* setRoute(listener.instanceId, (route) => ({ ...route, port: listener.port }));
    }
    yield* apply;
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

  const onMachineChanged = Effect.fn("mobile.mesh.onMachineChanged")(function* (
    event: MachineEvent,
  ) {
    const machine = yield* machineFor(event.instanceId);
    if (machine === undefined) return;
    // Hints of what the transport already did (its listener refuses now): suspend, then let a
    // fresh session decide.
    yield* setLive(event.instanceId, false);
    yield* suspend(machine.environmentId, true);
    if (event.reason === "unbound") {
      yield* bind(event.instanceId);
      yield* apply;
    }
    yield* startLoop(event.instanceId, machine.label);
  });

  const onPairedMachines = Effect.fn("mobile.mesh.onPairedMachines")(function* (
    paired: ReadonlyArray<PairedMachine>,
  ) {
    yield* Ref.set(
      pairedNames,
      new Map(paired.map((machine) => [machine.instanceId, machine.name])),
    );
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

  const events = Stream.callback<Event>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const offer = (event: Event) => Queue.offerUnsafe(queue, event);
        const stops = [
          native.onLifecycle((event) => offer({ _tag: "lifecycle", event })),
          native.onMachineChanged((event) => offer({ _tag: "machine", event })),
          native.onPairedMachines((machines) => offer({ _tag: "paired", machines })),
        ];
        return () => stops.forEach((stop) => stop());
      }),
      (stop) => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  );

  const handle = (event: Event) => {
    switch (event._tag) {
      case "lifecycle":
        return event.event.phase === "foreground" ? onForeground(event.event) : onBackground;
      case "machine":
        return onMachineChanged(event.event);
      case "paired":
        return onPairedMachines(event.machines);
    }
  };

  const startup = Effect.gen(function* () {
    // Seed first, from what was stored: cached threads show before the node is even open.
    const stored = yield* store.read.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not read the stored Mesh machines", error).pipe(
          Effect.as<MeshMachinesDocument>({ machines: [], retired: [] }),
        ),
      ),
    );
    yield* Ref.set(document, stored);
    yield* Deferred.succeed(loaded, undefined);
    for (const machine of stored.machines) yield* bind(machine.instanceId);
    yield* apply;
    for (const machine of stored.machines) {
      if (!machine.enabled)
        yield* registry.setEnabled(machine.environmentId, false).pipe(Effect.ignore);
    }
    yield* hasForwardedDial;
    const lifecycle = yield* call(() => native.lifecycle()).pipe(Effect.option);
    yield* Stream.runForEach(events, handle).pipe(Effect.forkScoped);
    if (Option.isSome(lifecycle) && lifecycle.value.phase === "foreground") {
      yield* onForeground(lifecycle.value);
    }
  });
  yield* startup.pipe(Effect.forkScoped);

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
      yield* setLive(machine.instanceId, false);
    }
    if (machine === undefined && retired === undefined) return;
    yield* saveDocument((current) => ({
      machines: current.machines.filter((other) => other.environmentId !== environmentId),
      retired: current.retired.filter((other) => other.environmentId !== environmentId),
    }));
    yield* apply;
  });

  const setEnabled: MeshFollower["setEnabled"] = Effect.fn("mobile.mesh.setEnabled")(
    function* (environmentId, enabled) {
      yield* Deferred.await(loaded);
      yield* saveDocument((current) => ({
        ...current,
        machines: current.machines.map((machine) =>
          machine.environmentId === environmentId ? { ...machine, enabled } : machine,
        ),
      }));
      yield* registry.setEnabled(environmentId, enabled);
      const { machine } = yield* byEnvironment(environmentId);
      if (machine === undefined) return;
      if (enabled) {
        yield* startLoop(machine.instanceId, machine.label);
      } else {
        yield* FiberMap.remove(loops, machine.instanceId);
        yield* setLive(machine.instanceId, false);
        yield* call(() => native.setForwarding(machine.instanceId, false)).pipe(Effect.ignore);
      }
    },
  );

  const retry: MeshFollower["retry"] = Effect.fn("mobile.mesh.retry")(function* (environmentId) {
    const { machine } = yield* byEnvironment(environmentId);
    if (machine === undefined) return yield* registry.retryNow(environmentId);
    yield* startLoop(machine.instanceId, machine.label);
    yield* registry.retryNow(environmentId);
  });

  return { forget, setEnabled, retry } satisfies MeshFollower;
});
