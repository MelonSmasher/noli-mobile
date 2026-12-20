import { describe, expect, it } from "@effect/vitest";
import {
  type BearerConnectionRegistration,
  EnvironmentNotRegisteredError,
  EnvironmentRegistry,
  type PlatformConnectionRegistration,
} from "@noli/client-runtime/connection";
import { EnvironmentId } from "@noli/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as Follower from "./follower";
import type { ExchangeAnswer } from "./session";
import {
  type MeshMachineStore,
  MeshMachineStoreError,
  type MeshMachinesDocument,
} from "./machines-document";

const A = "a".repeat(64);
const B = "b".repeat(64);
const envA = EnvironmentId.make("environment-a");
const envB = EnvironmentId.make("environment-b");
const C = "c".repeat(64);
const envC = EnvironmentId.make("environment-c");

const descriptor = (environmentId: string, label: string): ExchangeAnswer => ({
  status: 200,
  body: JSON.stringify({
    environmentId,
    label,
    platform: { os: "linux", arch: "x64" },
    serverVersion: "0.2.0",
    capabilities: { repositoryIdentity: true },
  }),
});

const guardedGrant: ExchangeAnswer = {
  status: 200,
  body: JSON.stringify({ bearerToken: "fresh", protocolVersions: [2], forwardedGuard: true }),
};

/** A rejection as the native module makes one: an error with a Mesh error code. */
const nativeFailure = (code: string) => Object.assign(new Error(code), { code });

interface Fake {
  forwardedDial: boolean;
  start: () => Promise<{ readonly forwardedDial: boolean }>;
  waitReady: (instanceId: string) => Promise<void>;
  lifecycle: () => Promise<Follower.MeshLifecycle>;
  session: (instanceId: string) => Promise<ExchangeAnswer>;
  descriptor: (instanceId: string) => Promise<ExchangeAnswer>;
  forget: (instanceId: string) => Promise<void>;
  pairConfirm: (requestId: string) => Promise<void>;
  /** Settles once the confirmed pairing is stored; at once unless a test holds it. */
  pairingSettled?: (requestId: string) => Promise<string | null>;
  setForwarding: (instanceId: string, forwarding: boolean) => Promise<unknown>;
  ports: Map<string, number>;
  /** How many reads of the stored machines fail first (a locked phone). */
  unreadable: number;
  /** Runs before each save; a rejection fails it. Saves are synchronous without it. */
  beforeSave?: () => Promise<void>;
  /** Runs before the registry ends a suspension. */
  beforeResume?: () => Promise<void>;
  /** How many snapshots keep an entry they leave out, as a removal the registry could not finish does. */
  keptRemovals?: number;
  /** Asked at each snapshot that leaves an entry out, after `keptRemovals`: true keeps it. */
  keepsRemoval?: () => boolean;
  /** Awaited between a removed entry going and its data being cleared, as the real registry does. */
  duringRemoval?: () => Promise<void>;
  /** Environments whose data a removal cleared. */
  cleaned?: Set<EnvironmentId>;
  /** Asked before a new entry is installed: true leaves it out, as a failed install does. */
  skipsInstall?: (environmentId: EnvironmentId) => boolean;
  /** Skips a snapshot equal to the last applied, as the real registry does, saying `reconcile`. */
  dedupes?: boolean;
  /** The identity reset fails: before it commits (a locked key), or after (`reset_incomplete`). */
  resetFails?: "key_locked" | "reset_incomplete";
  /** This device's identity before any reset; a reset that commits replaces it. */
  identity?: string;
  /** Whether the node is open when asked its identity; closed answers `not_started`. */
  nodeOpen?: () => boolean;
  /** What the node itself reports as paired, whatever status was emitted. */
  pairedNow?: ReadonlyArray<string>;
  /** Disconnecting the node fails. */
  disconnectFails?: boolean;
  enableFails?: boolean;
  /** The node is off at launch, as one the user turned off keeps. */
  nodeOff?: boolean;
  /** A switch that takes effect and still rejects (a reply lost on the way back). */
  switchTakesThenFails?: boolean;
  /** Reading whether the node is enabled fails. */
  enabledUnreadable?: boolean;
  /** Disconnecting finds the node closed (`not_started`) while this holds. */
  disconnectClosed?: () => boolean;
  /** What the node's last discovery found online. */
  onlineNow?: ReadonlyArray<string>;
  /** What the node reports as paired at each of its next reads, in turn. */
  pairedSequence?: Array<ReadonlyArray<string>>;
  /** Awaited inside the identity reset, before it commits. */
  duringReset?: () => Promise<void>;
  /** How many installs of a new connection id keep the previous entry, as a failed install does. */
  keptReplacements?: number;
  /** Listeners still forwarding from before (a JavaScript reload keeps native listeners as they are). */
  inherited?: ReadonlyArray<string>;
}

/** Whether a session answer carries the forwarded guard, as the native transport reads it. */
const guarded = (answer: ExchangeAnswer) => {
  if (answer.status !== 200) return false;
  try {
    return (JSON.parse(answer.body) as { forwardedGuard?: unknown }).forwardedGuard === true;
  } catch {
    return false;
  }
};

/** A native module the test drives, and every call the follower made, in order. */
function makeNative(fake: Fake, sessions: Queue.Queue<string>) {
  const calls: string[] = [];
  /** Listeners forwarding now, as the native transport has them. */
  const forwarding = new Set<string>();
  /** Fresh guarded grants this foreground: forwarding needs one, as the native module does. */
  const grants = new Set<string>(fake.inherited);
  for (const instanceId of fake.inherited ?? []) forwarding.add(instanceId);
  let started = false;
  /** Listeners that failed (`unbound`): a session asked on one is cancelled until it is bound again. */
  const failed = new Set<string>();
  /** The machines the last status paired; until one, every machine is taken as paired. */
  let paired: ReadonlySet<string> | null = null;
  const unpaired = (instanceId: string) => paired !== null && !paired.has(instanceId);
  const revoke = (instanceId: string) => {
    grants.delete(instanceId);
    forwarding.delete(instanceId);
  };
  /**
   * Checks, as the follower tells a listener to refuse, that its entry connects nothing, and, as
   * it tells one to forward, that the registry holds that machine's own registration.
   */
  const refusing = {
    check: (_instanceId: string) => undefined as void,
    forwarding: (_instanceId: string) => undefined as void,
  };
  let lifecycle: ((event: Follower.MeshLifecycle) => void) | undefined;
  let machine: ((event: { instanceId: string; port: number; reason: string }) => void) | undefined;
  let pairedListener:
    | ((machines: ReadonlyArray<{ instanceId: string; name: string }>, enabled: boolean) => void)
    | undefined;
  let closedListener: (() => void) | undefined;
  let subscribed: () => void = () => undefined;
  /** Settles once the follower listens to status, so a test's announcement is not lost. */
  const pairedReady = new Promise<void>((resolve) => (subscribed = resolve));
  let identity = fake.identity ?? "phone";
  /** Whether the node is on, as its status would say. */
  let enabledNow = fake.nodeOff !== true;
  const native: Follower.MeshNative = {
    start: async () => {
      const info = await fake.start();
      started = true;
      return info;
    },
    // The listener is torn down first, whether or not Mesh Core then forgets the machine.
    forget: async (instanceId) => {
      calls.push(`forget ${instanceId.slice(0, 1)}`);
      revoke(instanceId);
      return fake.forget(instanceId);
    },
    pairConfirm: async (requestId) => {
      calls.push(`confirm ${requestId}`);
      return fake.pairConfirm(requestId);
    },
    pairingSettled: (requestId) => fake.pairingSettled?.(requestId) ?? Promise.resolve(null),
    onPairedMachines: (listener, onClosed) => {
      pairedListener = listener;
      closedListener = onClosed;
      subscribed();
      return () => {
        pairedListener = undefined;
        closedListener = undefined;
      };
    },
    bind: async (instanceId) => {
      failed.delete(instanceId);
      return { port: fake.ports.get(instanceId) ?? 0 };
    },
    setForwarding: async (instanceId, on) => {
      calls.push(`forward ${instanceId.slice(0, 1)} ${on}`);
      if (!on) refusing.check(instanceId);
      else refusing.forwarding(instanceId);
      if (on && !fake.forwardedDial) throw nativeFailure("unsupported");
      if (on && !grants.has(instanceId)) throw nativeFailure("no_guard");
      const result = await fake.setForwarding(instanceId, on);
      if (on) forwarding.add(instanceId);
      else forwarding.delete(instanceId);
      return result;
    },
    lifecycle: () => fake.lifecycle(),
    onLifecycle: (listener) => {
      lifecycle = listener;
      return () => (lifecycle = undefined);
    },
    onMachineChanged: (listener) => {
      machine = listener;
      return () => (machine = undefined);
    },
    waitReady: async (instanceId) => {
      if (!started) throw nativeFailure("not_started");
      if (unpaired(instanceId)) throw nativeFailure("not_paired");
      return fake.waitReady(instanceId);
    },
    // Any answer but a guarded 200 withholds the guard, and the listener refuses; a guard that
    // was held is announced lost before the answer comes back, as the native transport does.
    session: async (instanceId) => {
      calls.push(`session ${instanceId.slice(0, 1)}`);
      Queue.offerUnsafe(sessions, instanceId);
      if (unpaired(instanceId)) throw nativeFailure("not_paired");
      if (failed.has(instanceId)) throw nativeFailure("cancelled");
      try {
        const answer = await fake.session(instanceId);
        if (guarded(answer)) {
          grants.add(instanceId);
        } else {
          const held = grants.has(instanceId) || forwarding.has(instanceId);
          revoke(instanceId);
          if (held)
            machine?.({ instanceId, port: fake.ports.get(instanceId) ?? 0, reason: "guard_lost" });
        }
        return answer;
      } catch (error) {
        if (["protocol", "too_large", "denied"].includes((error as { code?: string }).code ?? ""))
          revoke(instanceId);
        throw error;
      }
    },
    descriptor: (instanceId) => fake.descriptor(instanceId),
    enable: async () => {
      calls.push("enable");
      if (fake.switchTakesThenFails === true) {
        enabledNow = true;
        throw nativeFailure("busy");
      }
      if (fake.enableFails === true) throw nativeFailure("busy");
      enabledNow = true;
    },
    disconnect: async () => {
      calls.push("disconnect");
      if (fake.disconnectFails === true) throw nativeFailure("busy");
      if (fake.disconnectClosed?.() === true) throw nativeFailure("not_started");
      if (fake.switchTakesThenFails === true) {
        enabledNow = false;
        grants.clear();
        forwarding.clear();
        throw nativeFailure("busy");
      }
      enabledNow = false;
      // Every listener refuses, as the native fence does.
      grants.clear();
      forwarding.clear();
    },
    reset: async () => {
      calls.push("reset");
      await fake.duringReset?.();
      if (fake.resetFails === "key_locked") throw nativeFailure("key_locked");
      identity = `${identity}-reset`;
      grants.clear();
      forwarding.clear();
      if (fake.resetFails === "reset_incomplete") throw nativeFailure("reset_incomplete");
    },
    acknowledgeStateReset: async () => {
      calls.push("acknowledge");
    },
    identity: async () => {
      if (fake.nodeOpen?.() === false) throw nativeFailure("not_started");
      return identity;
    },
    enabled: async () => {
      if (fake.enabledUnreadable === true) throw nativeFailure("internal");
      return enabledNow;
    },
    // The node's own view: what was last emitted, unless the test says otherwise.
    presence: async () => ({
      paired:
        fake.pairedSequence?.shift() ?? fake.pairedNow ?? (paired === null ? [] : [...paired]),
      online: fake.onlineNow ?? [],
    }),
  };
  return {
    native,
    calls,
    pairedReady,
    forwarding,
    refusing,
    // The native module acts first: a background or a failed listener refuses before JavaScript hears.
    // Every transition ends every grant and makes every listener refuse.
    emitLifecycle: (event: Follower.MeshLifecycle) => {
      grants.clear();
      forwarding.clear();
      lifecycle?.(event);
    },
    emitMachine: (event: { instanceId: string; port: number; reason: string }) => {
      revoke(event.instanceId);
      if (event.reason === "unbound") failed.add(event.instanceId);
      machine?.(event);
    },
    /** The status stream finds the node not running. */
    emitClosed: () => closedListener?.(),
    emitPaired: (machines: ReadonlyArray<{ instanceId: string; name: string }>, enabled = true) => {
      paired = new Set(machines.map((machine) => machine.instanceId));
      for (const instanceId of [...grants, ...forwarding]) {
        if (unpaired(instanceId)) revoke(instanceId);
      }
      enabledNow = enabled;
      pairedListener?.(machines, enabled);
    },
  };
}

/**
 * A registry that keeps entries as the real one does (`suspended` seeds only a new entry; an entry
 * left out of a snapshot goes) and checks the follower's promise after every change: no entry is
 * connectable unless its listener forwards, and a retired binding never is.
 */
const makeRegistry = (
  storedNow: () => MeshMachinesDocument,
  forwarding: ReadonlySet<string>,
  refusing: { check: (instanceId: string) => void; forwarding: (instanceId: string) => void },
  {
    beforeResume,
    keptRemovals = 0,
    keptReplacements = 0,
    keepsRemoval = () => false,
    duringRemoval,
    cleaned,
    skipsInstall,
    dedupes,
  }: Pick<
    Fake,
    | "beforeResume"
    | "keptRemovals"
    | "keptReplacements"
    | "keepsRemoval"
    | "duringRemoval"
    | "cleaned"
    | "skipsInstall"
    | "dedupes"
  >,
) =>
  Effect.gen(function* () {
    let keeping = keptRemovals;
    let replacing = keptReplacements;
    // What the follower reads back: each entry's target and whether it carries a verdict.
    const listed = yield* SubscriptionRef.make<
      ReadonlyMap<
        EnvironmentId,
        {
          target: { _tag: string; connectionId: string };
          enabled: boolean;
          unsupportedReason?: string;
        }
      >
    >(new Map());
    const snapshots = yield* Queue.unbounded<ReadonlyArray<PlatformConnectionRegistration>>();
    /** What each snapshot left installed: an environment's connection id and whether it is blocked. */
    const installs =
      yield* Queue.unbounded<
        ReadonlyMap<EnvironmentId, { connectionId: string; blocked: boolean }>
      >();
    const changes = yield* Queue.unbounded<string>();
    let applied: ReadonlyArray<PlatformConnectionRegistration> | undefined;
    const violations: string[] = [];
    const entries = new Map<
      EnvironmentId,
      {
        connectionId: string;
        suspended: boolean;
        enabled: boolean;
        blocked: boolean;
        /** The registration's verdict text, shown while it is blocked. */
        reason?: string;
        /** A verdict the connection reached itself: it outlives registrations for one address. */
        refused?: boolean;
      }
    >();
    const check = (environmentId: EnvironmentId) => {
      const entry = entries.get(environmentId);
      if (entry === undefined || !entry.enabled || entry.suspended || entry.blocked) return;
      if (entry.refused === true) return;
      const instanceId = entry.connectionId.startsWith("mesh:")
        ? entry.connectionId.slice(5)
        : null;
      if (instanceId === null || !forwarding.has(instanceId)) {
        violations.push(`${entry.connectionId} connectable while its listener refuses`);
      }
    };
    // A listener forwards only for a machine whose own registration the registry holds.
    refusing.forwarding = (instanceId) => {
      const bound = storedNow().machines.find((machine) => machine.instanceId === instanceId);
      const entry = bound === undefined ? undefined : entries.get(bound.environmentId);
      if (entry?.connectionId !== `mesh:${instanceId}`) {
        violations.push(`mesh:${instanceId} forwards before its registration is installed`);
      }
    };
    // The follower suspends (or blocks) an entry before it tells the listener to refuse.
    refusing.check = (instanceId) => {
      for (const entry of entries.values()) {
        if (entry.connectionId !== `mesh:${instanceId}`) continue;
        if (entry.enabled && !entry.suspended && !entry.blocked) {
          violations.push(`${entry.connectionId} told to refuse while connectable`);
        }
      }
    };
    // Read when it runs: what the registry holds at that moment.
    const publish = Effect.suspend(() =>
      SubscriptionRef.set(
        listed,
        new Map(
          [...entries].map(([id, entry]) => [
            id,
            {
              target: { _tag: "BearerConnectionTarget", connectionId: entry.connectionId },
              enabled: entry.enabled,
              // The connection's own verdict shows over the registration's, as the registry keeps it.
              ...(entry.refused === true
                ? { unsupportedReason: "refused by the connection" }
                : entry.blocked
                  ? { unsupportedReason: entry.reason ?? "blocked" }
                  : {}),
            },
          ]),
        ),
      ),
    );
    const registry = {
      entries: listed,
      // Asynchronous, as the real one is (it takes locks and clears storage): an interruption can
      // land before it applies.
      reconcilePlatform: (registrations: ReadonlyArray<PlatformConnectionRegistration>) =>
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          if (dedupes === true) {
            yield* Queue.offer(changes, "reconcile");
            if (applied !== undefined && Equal.equals(applied, registrations)) return;
            applied = registrations;
          }
          const seen = new Set<EnvironmentId>();
          for (const registration of registrations) {
            if (registration._tag !== "BearerConnectionRegistration") continue;
            const id = registration.target.environmentId;
            seen.add(id);
            const previous = entries.get(id);
            if (previous === undefined && skipsInstall?.(id) === true) continue;
            if (
              previous !== undefined &&
              previous.connectionId !== registration.target.connectionId &&
              replacing > 0
            ) {
              replacing -= 1;
              continue;
            }
            entries.set(id, {
              connectionId: registration.target.connectionId,
              suspended: previous?.suspended ?? registration.suspended === true,
              enabled: previous?.enabled ?? true,
              blocked: registration.unsupported !== undefined,
              ...(registration.unsupported === undefined
                ? {}
                : { reason: registration.unsupported.reason }),
              refused:
                previous?.connectionId === registration.target.connectionId &&
                previous.refused === true,
            });
          }
          const left = [...entries.keys()].filter((id) => !seen.has(id));
          let removed: EnvironmentId[] = [];
          if (left.length > 0 && keeping > 0) keeping -= 1;
          else if (left.length === 0 || !keepsRemoval()) removed = left;
          for (const id of removed) entries.delete(id);
          if (removed.length > 0 && duringRemoval !== undefined) {
            yield* publish;
            yield* Effect.promise(duringRemoval);
          }
          for (const id of removed) cleaned?.add(id);
          for (const id of entries.keys()) check(id);
          yield* publish;
          yield* Queue.offer(
            installs,
            new Map(
              [...entries].map(([id, entry]) => [
                id,
                { connectionId: entry.connectionId, blocked: entry.blocked },
              ]),
            ),
          );
          yield* Queue.offer(snapshots, registrations);
        }),
      setPlatformSuspended: (environmentId: EnvironmentId, suspended: boolean) =>
        Effect.gen(function* () {
          if (!suspended && beforeResume !== undefined) yield* Effect.promise(beforeResume);
          const entry = entries.get(environmentId);
          if (entry === undefined)
            return yield* new EnvironmentNotRegisteredError({ environmentId });
          if (entry !== undefined) entry.suspended = suspended;
          check(environmentId);
          yield* publish;
          yield* Queue.offer(changes, `${suspended ? "suspend" : "resume"} ${environmentId}`);
        }),
      setEnabled: (environmentId: EnvironmentId, enabled: boolean) =>
        Effect.gen(function* () {
          const entry = entries.get(environmentId);
          if (entry === undefined)
            return yield* new EnvironmentNotRegisteredError({ environmentId });
          if (entry !== undefined) entry.enabled = enabled;
          // As the real one does: switching on retries a verdict the connection reached itself,
          // unless the platform's own registration is refused (then only its next word can).
          if (enabled && !entry.blocked) entry.refused = false;
          check(environmentId);
          yield* publish;
          yield* Queue.offer(changes, `${enabled ? "enable" : "disable"} ${environmentId}`);
        }),
      retryNow: (environmentId: EnvironmentId) =>
        Queue.offer(changes, `retry ${environmentId}`).pipe(Effect.asVoid),
      setCompatibility: (environmentId: EnvironmentId, error: unknown) =>
        Effect.gen(function* () {
          const entry = entries.get(environmentId);
          if (entry === undefined) return;
          entry.refused = error !== null;
          if (error === null) entry.blocked = false;
          check(environmentId);
          yield* publish;
          yield* Queue.offer(changes, `${error === null ? "clear" : "refuse"} ${environmentId}`);
        }),
      remove: (environmentId: EnvironmentId) =>
        Effect.gen(function* () {
          yield* Queue.offer(changes, `remove ${environmentId}`);
          return yield* new EnvironmentNotRegisteredError({ environmentId });
        }),
    };
    /** The connection reaching a verdict itself, as an incompatible configuration does. */
    const refuse = (environmentId: EnvironmentId) =>
      registry.setCompatibility(environmentId, "incompatible");
    return { registry, snapshots, installs, changes, violations, refuse, listed };
  });

const memoryStore = (
  initial: MeshMachinesDocument,
  { unreadable, beforeSave }: Pick<Fake, "unreadable" | "beforeSave">,
  reads: Queue.Queue<boolean>,
  saves: Queue.Queue<MeshMachinesDocument>,
) => {
  let document = initial;
  let failing = unreadable;
  const store: MeshMachineStore = {
    read: Effect.suspend(() => {
      const fails = failing > 0;
      failing -= 1;
      Queue.offerUnsafe(reads, !fails);
      return fails
        ? Effect.fail(new MeshMachineStoreError({ operation: "load", cause: "locked" }))
        : Effect.succeed(document);
    }),
    update: (transform) => {
      const save = Effect.sync(() => {
        document = transform(document);
        Queue.offerUnsafe(saves, document);
        return document;
      });
      if (beforeSave === undefined) return save;
      return Effect.tryPromise({
        try: beforeSave,
        catch: (cause) => new MeshMachineStoreError({ operation: "save", cause }),
      }).pipe(Effect.andThen(save));
    },
  };
  return { store, current: () => document };
};

const run = <E>(
  fake: Fake,
  initial: MeshMachinesDocument,
  test: (context: {
    follower: Follower.MeshFollower;
    driver: ReturnType<typeof makeNative>;
    snapshots: Queue.Queue<ReadonlyArray<PlatformConnectionRegistration>>;
    changes: Queue.Queue<string>;
    sessions: Queue.Queue<string>;
    stored: () => MeshMachinesDocument;
    /** Each read of the stored machines: whether it succeeded. */
    reads: Queue.Queue<boolean>;
    installs: Queue.Queue<ReadonlyMap<EnvironmentId, { connectionId: string; blocked: boolean }>>;
    saves: Queue.Queue<MeshMachinesDocument>;
    refuse: (environmentId: EnvironmentId) => Effect.Effect<void>;
    /** The registry's entries, as the follower reads them. */
    entries: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<
        EnvironmentId,
        {
          readonly target: { readonly connectionId: string };
          readonly enabled: boolean;
          readonly unsupportedReason?: string;
        }
      >
    >;
  }) => Effect.Effect<void, E>,
  options: Partial<Follower.MeshFollowerOptions> = {},
) =>
  Effect.gen(function* () {
    const sessions = yield* Queue.unbounded<string>();
    const reads = yield* Queue.unbounded<boolean>();
    const saves = yield* Queue.unbounded<MeshMachinesDocument>();
    const driver = makeNative(fake, sessions);
    const memory = memoryStore(initial, fake, reads, saves);
    const { registry, snapshots, installs, changes, violations, refuse, listed } =
      yield* makeRegistry(memory.current, driver.forwarding, driver.refusing, fake);
    yield* Effect.gen(function* () {
      const follower = yield* Follower.make({ clientVersion: "0.2.0", ...options }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(Follower.MeshNativeClient, driver.native),
            Layer.succeed(Follower.MeshMachineStoreService, memory.store),
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry as never),
          ),
        ),
      );
      yield* test({
        follower,
        driver,
        snapshots,
        changes,
        sessions,
        stored: memory.current,
        reads,
        saves,
        installs,
        refuse,
        entries: listed as never,
      });
      expect(violations).toEqual([]);
    }).pipe(Effect.scoped);
    // Once the follower is gone, no listener forwards.
    expect([...driver.forwarding]).toEqual([]);
  });

/** Retries a millisecond apart, on the real clock: the test waits on events, never on time. */
const quickBackoff = { initialBackoff: "1 millis", maxBackoff: "4 millis" } as const;

const fake = (overrides: Partial<Fake> = {}): Fake => ({
  forwardedDial: true,
  start: async () => ({ forwardedDial: overrides.forwardedDial ?? true }),
  lifecycle: async () => ({
    phase: "foreground",
    epoch: "2",
    listeners: [...(overrides.ports ?? new Map([[A, 50_001]]))].map(([instanceId, port]) => ({
      instanceId,
      port,
    })),
  }),
  waitReady: async () => undefined,
  session: async () => guardedGrant,
  descriptor: async () => descriptor(envA, "Studio"),
  forget: async () => undefined,
  pairConfirm: async () => undefined,
  setForwarding: async () => undefined,
  ports: new Map([[A, 50_001]]),
  unreadable: 0,
  ...overrides,
});

const stored = (enabled = true): MeshMachinesDocument => ({
  machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled }],
  retired: [],
});

const machineIn = (
  snapshot: ReadonlyArray<PlatformConnectionRegistration>,
  environmentId: EnvironmentId,
) =>
  snapshot.find(
    (registration): registration is BearerConnectionRegistration =>
      registration._tag === "BearerConnectionRegistration" &&
      registration.target.environmentId === environmentId,
  );

/** Takes snapshots until the environment's registration carries a verdict; returns that snapshot. */
const verdictFor = (
  snapshots: Queue.Queue<ReadonlyArray<PlatformConnectionRegistration>>,
  environmentId: EnvironmentId,
) =>
  Effect.gen(function* () {
    let latest = yield* Queue.take(snapshots);
    while (machineIn(latest, environmentId)?.unsupported === undefined)
      latest = yield* Queue.take(snapshots);
    return latest;
  });

/** Takes changes until every one of `expected` has arrived, in any order. */
const untilAll = (changes: Queue.Queue<string>, expected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const missing = new Set(expected);
    while (missing.size > 0) missing.delete(yield* Queue.take(changes));
  });

/** Takes changes until `expected` arrives; returns everything taken, `expected` last. */
const until = (changes: Queue.Queue<string>, expected: string) =>
  Effect.gen(function* () {
    const seen: string[] = [];
    while (seen.at(-1) !== expected) seen.push(yield* Queue.take(changes));
    return seen;
  });

describe("the Mesh route follower", () => {
  it.effect("seeds stored machines suspended at launch, with the user's switch", () =>
    run(
      fake({ session: () => new Promise(() => undefined) }),
      stored(false),
      ({ follower, snapshots, changes }) =>
        Effect.gen(function* () {
          const seeded = machineIn(yield* Queue.take(snapshots), envA);
          expect(seeded?.suspended).toBe(true);
          // Settings lists it from the stored record, installed or not.
          expect(yield* SubscriptionRef.get(follower.stored)).toEqual(stored(false).machines);
          expect(seeded?.profile.httpBaseUrl).toBe("http://127.0.0.1:50001");
          expect(seeded?.credential.token).toBe("");
          expect(yield* Queue.take(changes)).toBe(`disable ${envA}`);
        }),
    ),
  );

  it.effect("forwards only after a fresh guarded session, then ends the suspension", () =>
    run(fake(), stored(), ({ driver, snapshots, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // Refusals aside (the listener told to refuse at launch, and before a new token's check).
        expect(driver.calls.filter((call) => call !== "forward a false")).toEqual([
          "session a",
          "forward a true",
        ]);
        let latest = yield* Queue.take(snapshots);
        while (machineIn(latest, envA)?.credential.token !== "fresh")
          latest = yield* Queue.take(snapshots);
        expect(machineIn(latest, envA)?.unsupported).toBeUndefined();
      }),
    ),
  );

  it.effect("keeps every listener refusing on a Mesh Core without the forwarded dial", () =>
    run(fake({ forwardedDial: false }), stored(), ({ driver, snapshots }) =>
      Effect.gen(function* () {
        // The grant is read, but nothing may forward: the machine is blocked instead.
        const latest = yield* verdictFor(snapshots, envA);
        expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
          /cannot reach paired machines/,
        );
        expect(driver.calls).not.toContain("forward a true");
      }),
    ),
  );

  it.effect("blocks a machine with a version skew, and never forwards to it", () =>
    run(
      fake({
        session: async () => ({
          status: 200,
          body: JSON.stringify({ bearerToken: "t", protocolVersions: [2], serverVersion: "0.1.9" }),
        }),
      }),
      stored(),
      ({ driver, snapshots }) =>
        Effect.gen(function* () {
          const latest = yield* verdictFor(snapshots, envA);
          expect(machineIn(latest, envA)?.unsupported?.versionSkew).toMatchObject({
            behind: "server",
            serverVersion: "0.1.9",
          });
          expect(driver.calls).not.toContain("forward a true");
        }),
    ),
  );

  it.effect("stops asking a machine that denied this device", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
        session: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant),
      }),
      stored(),
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          const latest = yield* verdictFor(snapshots, envA);
          expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
            /no longer accepts this device/,
          );
          // Neither time nor a status change asks it again; the status that brings a second
          // machine is handled once that machine forwards.
          yield* TestClock.adjust("5 minutes");
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "laptop" },
          ]);
          yield* until(changes, `resume ${envB}`);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
          // Nor does the next foreground: a denial stands until the user acts.
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [
              { instanceId: A, port: 50_001 },
              { instanceId: B, port: 50_002 },
            ],
          });
          yield* until(changes, `resume ${envB}`);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
        }),
    ),
  );

  it.live("keeps a forwarding machine connected through a transient failure", () => {
    let answers = 0;
    return run(
      fake({
        session: () => {
          answers += 1;
          if (answers === 1) return Promise.resolve(guardedGrant);
          if (answers === 2) return Promise.reject(nativeFailure("unavailable"));
          return new Promise(() => undefined);
        },
      }),
      stored(),
      ({ follower, changes, sessions }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Queue.take(sessions);
          // Asked again at once; the machine is unreachable.
          yield* follower.retry(envA);
          yield* Queue.take(sessions);
          // The third session comes only after the failure was handled.
          yield* Queue.take(sessions);
          const seen = yield* Queue.takeAll(changes);
          expect(seen).not.toContain(`suspend ${envA}`);
        }),
      quickBackoff,
    );
  });

  it.effect("suspends a machine whose session answer withdrew the guard", () => {
    let answers = 0;
    return run(
      fake({
        session: () => Promise.resolve(answers++ === 0 ? guardedGrant : { status: 403, body: "" }),
      }),
      stored(),
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          yield* until(changes, `suspend ${envA}`);
        }),
    );
  });

  it.effect("learns a newly paired machine's environment from its descriptor", () =>
    run(
      fake({ descriptor: async () => descriptor(envB, "Laptop"), ports: new Map([[B, 50_002]]) }),
      { machines: [], retired: [] },
      ({ follower, driver, snapshots, stored: current }) =>
        Effect.gen(function* () {
          expect(yield* Queue.take(snapshots)).toEqual([]);
          expect(yield* SubscriptionRef.get(follower.stored)).toEqual([]);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envB) === undefined) latest = yield* Queue.take(snapshots);
          expect(machineIn(latest, envB)?.target.label).toBe("Laptop");
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          ]);
          expect(yield* SubscriptionRef.get(follower.stored)).toEqual(current().machines);
        }),
    ),
  );

  it.effect("keeps a machine's earlier environment, retired, when its descriptor changes", () =>
    run(
      fake({ descriptor: async () => descriptor(envB, "Studio") }),
      stored(),
      ({ snapshots, stored: current }) =>
        Effect.gen(function* () {
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envB) === undefined) latest = yield* Queue.take(snapshots);
          const retired = machineIn(latest, envA);
          expect(retired?.target.connectionId).toBe(`mesh-retired:${A}:${envA}`);
          expect(retired?.suspended).toBe(true);
          expect(current().retired).toEqual([
            { instanceId: A, environmentId: envA, label: "Studio" },
          ]);
        }),
    ),
  );

  it.effect("forgets a machine in Mesh Core first, then drops its registration", () => {
    let finish: () => void = () => undefined;
    let asked: () => void = () => undefined;
    const forgotten = new Promise<void>((resolve) => (finish = resolve));
    const forgetAsked = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        session: () => new Promise(() => undefined),
        forget: () => {
          asked();
          return forgotten;
        },
      }),
      stored(),
      ({ follower, snapshots, stored: current }) =>
        Effect.gen(function* () {
          yield* Queue.take(snapshots);
          const forgetting = yield* follower.forget(envA).pipe(Effect.forkChild);
          yield* Effect.promise(() => forgetAsked);
          // Mesh Core has not finished: the machine and its data are still here.
          expect(current().machines).toHaveLength(1);
          finish();
          yield* Fiber.join(forgetting);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA) !== undefined) latest = yield* Queue.take(snapshots);
          expect(current().machines).toEqual([]);
        }),
    );
  });

  it.effect("keeps a machine Mesh Core could not forget", () =>
    run(
      fake({
        session: () => new Promise(() => undefined),
        forget: () => Promise.reject(nativeFailure("busy")),
      }),
      stored(),
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower.forget(envA).pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "busy" });
          expect(current().machines).toHaveLength(1);
        }),
    ),
  );

  it.effect("suspends every machine in the background", () =>
    run(fake(), stored(), ({ driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
        yield* until(changes, `suspend ${envA}`);
      }),
    ),
  );

  it.effect("binds a failed listener again, suspended, before a fresh session", () => {
    const ports = new Map([[A, 50_001]]);
    return run(fake({ ports }), stored(), ({ driver, snapshots, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        ports.set(A, 50_009);
        driver.emitMachine({ instanceId: A, port: 0, reason: "unbound" });
        yield* until(changes, `suspend ${envA}`);
        let latest = yield* Queue.take(snapshots);
        while (machineIn(latest, envA)?.profile.httpBaseUrl !== "http://127.0.0.1:50009") {
          latest = yield* Queue.take(snapshots);
        }
        yield* until(changes, `resume ${envA}`);
      }),
    );
  });

  // That nothing is asked while it is off is shown by "runs no session for a switched-off machine".
  it.effect("follows a switched-off machine once it is switched on", () =>
    run(fake(), stored(false), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `disable ${envA}`);
        yield* follower.setEnabled(envA, true);
        yield* until(changes, `resume ${envA}`);
        expect(driver.calls.filter((call) => call !== "forward a false")).toEqual([
          "session a",
          "forward a true",
        ]);
      }),
    ),
  );

  it.effect("suspends a live binding before it is retired, and never resumes it", () => {
    let sessionsAsked = 0;
    let descriptorsRead = 0;
    return run(
      fake({
        // The second session's new token says the server restarted, and its descriptor moved
        // (the first grant is checked against a second read, still the same environment).
        session: async () => {
          sessionsAsked += 1;
          return sessionsAsked === 1
            ? guardedGrant
            : { ...guardedGrant, body: guardedGrant.body.replace("fresh", "rotated") };
        },
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead <= 2 ? envA : envB, "Studio");
        },
      }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          const seen = yield* until(changes, `resume ${envB}`);
          expect(seen).toContain(`suspend ${envA}`);
          expect(seen).not.toContain(`resume ${envA}`);
          expect(current().retired).toEqual([
            { instanceId: A, environmentId: envA, label: "Studio" },
          ]);
        }),
    );
  });

  it.live("checks the descriptor again after a failed read, before any session", () => {
    let descriptorsRead = 0;
    return run(
      fake({
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptorsRead === 1 ? { status: 503, body: "" } : descriptor(envB, "Studio");
        },
      }),
      stored(),
      ({ driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envB}`);
          expect(current().retired.map((binding) => binding.environmentId)).toEqual([envA]);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
        }),
      quickBackoff,
    );
  });

  it.effect("takes an environment that came back over again, never holding it twice", () => {
    let descriptorsRead = 0;
    return run(
      fake({
        descriptor: async () => {
          descriptorsRead += 1;
          // Two reads for the first grant (before the session and after it), then it is back.
          return descriptor(descriptorsRead <= 2 ? envB : envA, "Studio");
        },
      }),
      stored(),
      ({ driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envB}`);
          // The next foreground reads the descriptor again: the earlier environment is back.
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [{ instanceId: A, port: 50_001 }],
          });
          yield* until(changes, `resume ${envA}`);
          expect(current().machines.map((machine) => machine.environmentId)).toEqual([envA]);
          expect(current().retired.map((binding) => binding.environmentId)).toEqual([envB]);
        }),
    );
  });

  it.effect("suspends a machine Mesh Core no longer pairs once, keeps it, and leaves it be", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
      }),
      stored(),
      ({ driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          const before = driver.calls.length;
          driver.emitPaired([]);
          yield* until(changes, `suspend ${envA}`);
          expect(current().machines).toHaveLength(1);
          // The next status, which brings another machine, does not follow it again.
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* until(changes, `resume ${envB}`);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
          expect(
            driver.calls.slice(before).filter((call) => call === "forward a false"),
          ).toHaveLength(1);
        }),
    ),
  );

  it.live("asks no session for a machine whose listener could not be bound", () => {
    const ports = new Map<string, number>();
    return run(
      fake({ ports }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `suspend ${envA}`);
          expect(driver.calls).not.toContain("session a");
          ports.set(A, 50_003);
          yield* until(changes, `resume ${envA}`);
          expect(driver.calls.filter((call) => call !== "forward a false")).toEqual([
            "session a",
            "forward a true",
          ]);
        }),
      quickBackoff,
    );
  });

  it.effect(
    "suspends a live machine when it is switched off, and resumes it only once it forwards",
    () =>
      run(fake(), stored(), ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.setEnabled(envA, false);
          expect(yield* until(changes, `disable ${envA}`)).toContain(`suspend ${envA}`);
          const callsBefore = driver.calls.length;
          yield* follower.setEnabled(envA, true);
          yield* until(changes, `resume ${envA}`);
          expect(driver.calls.slice(callsBefore)).toEqual(["session a", "forward a true"]);
        }),
      ),
  );

  it.effect("switches on a machine that is off and was never installed, and installs it on", () => {
    let skipping = true;
    return run(
      fake({ skipsInstall: (environmentId) => skipping && environmentId === envA }),
      stored(false),
      ({ follower, changes, stored: current, entries }) =>
        Effect.gen(function* () {
          skipping = false;
          // The registry has nothing to switch: the choice is saved, and the loop installs it.
          yield* follower.setEnabled(envA, true);
          expect(current().machines.map((machine) => machine.enabled)).toEqual([true]);
          yield* until(changes, `resume ${envA}`);
          // Not switched off as it went in by the launch's switch-off, which could not land then.
          expect((yield* SubscriptionRef.get(entries)).get(envA)?.enabled).toBe(true);
        }),
    );
  });

  it.effect("switches on, with the machine, a switched-off entry it has not replaced yet", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Laptop"),
        // Taking the retired environment over: the registry keeps the retired entry once.
        keptReplacements: 1,
      }),
      {
        machines: [],
        retired: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: false }],
      },
      ({ follower, driver, changes, saves, entries }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          // B takes the environment over, off as the binding was; its install did not land.
          let saved = yield* Queue.take(saves);
          while (!saved.machines.some((machine) => machine.instanceId === B)) {
            saved = yield* Queue.take(saves);
          }
          expect(saved.machines.map((machine) => machine.enabled)).toEqual([false]);
          const held = (yield* SubscriptionRef.get(entries)).get(envA);
          expect(held?.target.connectionId).toBe(`mesh-retired:${A}:${envA}`);
          yield* follower.setEnabled(envA, true);
          // The install that replaces the retired entry starts on, so B connects.
          yield* until(changes, `resume ${envA}`);
          const installed = (yield* SubscriptionRef.get(entries)).get(envA);
          expect(installed?.target.connectionId).toBe(`mesh:${B}`);
          expect(installed?.enabled).toBe(true);
        }),
    ),
  );

  it.effect(
    "lists a machine that refused this device as denied, until it is asked again and grants",
    () => {
      let denying = true;
      return run(
        fake({
          descriptor: () =>
            denying
              ? Promise.reject(nativeFailure("denied"))
              : Promise.resolve(descriptor(envA, "Studio")),
        }),
        stored(),
        ({ follower, changes }) =>
          Effect.gen(function* () {
            const refused = yield* SubscriptionRef.changes(follower.denied).pipe(
              Stream.filter((all) => all.has(A)),
              Stream.runHead,
            );
            expect(Option.isSome(refused)).toBe(true);
            // Paired again on the machine: asked again, it grants, and is no longer listed.
            denying = false;
            yield* follower.retryMachine(A);
            yield* until(changes, `resume ${envA}`);
            expect((yield* SubscriptionRef.get(follower.denied)).has(A)).toBe(false);
          }),
      );
    },
  );

  it.effect(
    "asks a refused machine again once its pairing again is stored, sheet or no sheet",
    () => {
      let denying = true;
      let store: (paired: string) => void = () => undefined;
      const stored_ = new Promise<string | null>((resolve) => (store = resolve));
      return run(
        fake({
          descriptor: () =>
            denying
              ? Promise.reject(nativeFailure("denied"))
              : Promise.resolve(descriptor(envA, "Studio")),
          pairingSettled: () => stored_,
        }),
        stored(),
        ({ follower, changes }) =>
          Effect.gen(function* () {
            yield* SubscriptionRef.changes(follower.denied).pipe(
              Stream.filter((all) => all.has(A)),
              Stream.runHead,
            );
            // Paired again: the confirm answers, and the machine's owner has let this phone in.
            yield* follower.confirmPairing("request-1");
            denying = false;
            store(A);
            // Nothing asked by hand: the follower asks it again once the pairing is stored.
            yield* until(changes, `resume ${envA}`);
            yield* SubscriptionRef.changes(follower.denied).pipe(
              Stream.filter((all) => !all.has(A)),
              Stream.runHead,
            );
          }),
      );
    },
  );

  it.effect("restarts nothing when a pairing completes for a machine it follows already", () => {
    let store: (paired: string) => void = () => undefined;
    const stored_ = new Promise<string | null>((resolve) => (store = resolve));
    return run(fake({ pairingSettled: () => stored_ }), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const sessions = () => driver.calls.filter((call) => call.startsWith("session")).length;
        const before = sessions();
        yield* follower.confirmPairing("request-1");
        store(A);
        for (let turn = 0; turn < 20; turn += 1) yield* Effect.yieldNow;
        // No new session (its loop was not restarted), and no Retry asked of the registry.
        expect(sessions()).toBe(before);
        const meanwhile = yield* Queue.clear(changes);
        expect(meanwhile.filter((change) => change.startsWith("retry"))).toEqual([]);
      }),
    );
  });

  it.effect("follows a machine whose pairing completes while no loop runs for it", () => {
    let store: (paired: string) => void = () => undefined;
    const stored_ = new Promise<string | null>((resolve) => (store = resolve));
    let read: () => void = () => undefined;
    const readB = new Promise<void>((resolve) => (read = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        pairingSettled: () => stored_,
        descriptor: async (instanceId) => {
          if (instanceId === B) read();
          return instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop");
        },
      }),
      stored(),
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // B, not refused, is paired; no status has listed it, so nothing follows it yet.
          yield* follower.confirmPairing("request-1");
          store(B);
          yield* Effect.promise(() => readB);
          yield* until(changes, `resume ${envB}`);
        }),
    );
  });

  it.effect("asks a stored machine's registration to reconnect on its Retry", () =>
    run(fake(), stored(), ({ follower, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        yield* follower.retryMachine(A);
        yield* until(changes, `retry ${envA}`);
      }),
    ),
  );

  it.effect(
    "drops a refusal once the machine answers, though another record holds its environment",
    () => {
      let denying = true;
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
          ]),
          descriptor: async (instanceId) => {
            if (instanceId === A) return descriptor(envA, "Studio");
            if (denying) throw nativeFailure("denied");
            return descriptor(envA, "Studio");
          },
        }),
        stored(),
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([
              { instanceId: A, name: "studio" },
              { instanceId: B, name: "studio" },
            ]);
            yield* SubscriptionRef.changes(follower.denied).pipe(
              Stream.filter((all) => all.has(B)),
              Stream.runHead,
            );
            // Paired again, it answers with the environment A holds: it waits on that claim.
            denying = false;
            yield* follower.retryMachine(B);
            yield* pendingWhen(follower, (all) => all.get(B)?.reason === "waiting");
            yield* SubscriptionRef.changes(follower.denied).pipe(
              Stream.filter((all) => !all.has(B)),
              Stream.runHead,
            );
          }),
      );
    },
  );

  it.effect("gives a machine that refused this device its verdict, even on a descriptor read", () =>
    run(
      fake({ descriptor: () => Promise.reject(nativeFailure("denied")) }),
      stored(),
      ({ driver, snapshots }) =>
        Effect.gen(function* () {
          const latest = yield* verdictFor(snapshots, envA);
          expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
            /no longer accepts this device/,
          );
          expect(driver.calls).not.toContain("session a");
        }),
    ),
  );

  it.effect("runs no session for a switched-off machine while it follows the others", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: false },
          { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ driver, changes }) =>
        Effect.gen(function* () {
          // Both loops would start in the same foreground: B's session proves A's was skipped.
          yield* until(changes, `resume ${envB}`);
          expect(driver.calls).not.toContain("session a");
        }),
    ),
  );

  it.effect(
    "lets a machine paired again under a new identity take over its retired environment",
    () =>
      run(
        fake({ ports: new Map([[B, 50_002]]), descriptor: async () => descriptor(envA, "Studio") }),
        { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
        ({ driver, changes, stored: current }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([{ instanceId: B, name: "studio" }]);
            yield* until(changes, `resume ${envA}`);
            expect(current()).toEqual({
              machines: [{ instanceId: B, environmentId: envA, label: "Studio", enabled: true }],
              retired: [],
            });
          }),
      ),
  );

  it.effect("saves the user's switch with the machine", () =>
    run(
      fake({ session: () => new Promise(() => undefined) }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* follower.setEnabled(envA, false);
          yield* until(changes, `disable ${envA}`);
          expect(current().machines[0]?.enabled).toBe(false);
        }),
    ),
  );

  it.effect(
    "uses a rotated token after one descriptor read, when the environment is the same",
    () => {
      let sessionsAsked = 0;
      let descriptorsRead = 0;
      return run(
        fake({
          // Every session brings a new token, as a server that restarted does.
          session: async () => {
            sessionsAsked += 1;
            return {
              ...guardedGrant,
              body: guardedGrant.body.replace("fresh", `t${sessionsAsked}`),
            };
          },
          descriptor: async () => {
            descriptorsRead += 1;
            return descriptor(envA, "Studio");
          },
        }),
        stored(),
        ({ follower, snapshots, changes }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* follower.retry(envA);
            let latest = yield* Queue.take(snapshots);
            while (machineIn(latest, envA)?.credential.token !== "t2")
              latest = yield* Queue.take(snapshots);
            // One read for the rotation, after the two that checked the first grant.
            expect(sessionsAsked).toBe(2);
            expect(descriptorsRead).toBe(3);
          }),
      );
    },
  );

  it.effect(
    "never stores two machines under one environment, however their reads interleave",
    () => {
      let descriptorsAsked = 0;
      let both: () => void = () => undefined;
      const bothAsked = new Promise<void>((resolve) => (both = resolve));
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
          ]),
          // Both machines report the same environment, and neither read ends before both began.
          descriptor: async () => {
            descriptorsAsked += 1;
            if (descriptorsAsked === 2) both();
            await bothAsked;
            return descriptor(envA, "Studio");
          },
        }),
        { machines: [], retired: [] },
        ({ driver, saves }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([
              { instanceId: A, name: "studio" },
              { instanceId: B, name: "studio" },
            ]);
            yield* Queue.take(saves);
            const second = yield* Queue.take(saves);
            expect(second.machines.map((machine) => machine.environmentId)).toEqual([envA]);
          }),
      );
    },
  );

  it.live("forgets the binding named, even while the machine's environment is moving", () => {
    let asked: () => void = () => undefined;
    let release: () => void = () => undefined;
    const descriptorAsked = new Promise<void>((resolve) => (asked = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    return run(
      fake({
        session: () => new Promise(() => undefined),
        // The machine's server moved to another environment; its descriptor says so late.
        descriptor: async () => {
          asked();
          await released;
          return descriptor(envB, "Studio");
        },
        // The move would land while Mesh Core forgets, if the machine\'s loop were still running.
        forget: async () => {
          release();
          for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
        },
      }),
      stored(),
      ({ follower, snapshots, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => descriptorAsked);
          yield* follower.forget(envA);
          expect(current()).toEqual({ machines: [], retired: [] });
          let latest = yield* Queue.take(snapshots);
          while (latest.length > 0) latest = yield* Queue.take(snapshots);
        }),
    );
  });

  it.effect(
    "suspends a machine before Mesh Core forgets it, and keeps it marked if it cannot",
    () =>
      run(
        fake({ forget: () => Promise.reject(nativeFailure("busy")) }),
        stored(),
        ({ follower, driver, changes, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            const failed = yield* follower.forget(envA).pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "busy" });
            // The Forget stays asked: not followed again, and finished by a later one or launch.
            expect(current().machines).toEqual([{ ...stored().machines[0]!, forgetting: true }]);
            expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
          }),
      ),
  );

  it.live("follows nothing until the stored machines are read, so a switch stays off", () => {
    let report: () => void = () => undefined;
    const reported = new Promise<void>((resolve) => (report = resolve));
    return run(
      // Unreadable through the launch's three tries, the foreground and the next status.
      fake({
        unreadable: 5,
        // Reported once the launch has given up: an event does not wait behind its read.
        lifecycle: async () => {
          await reported;
          return { phase: "foreground", epoch: "2", listeners: [{ instanceId: A, port: 50_001 }] };
        },
      }),
      stored(false),
      ({ follower, driver, changes, reads }) =>
        Effect.gen(function* () {
          for (let read = 0; read < 3; read += 1) expect(yield* Queue.take(reads)).toBe(false);
          report();
          expect(yield* Queue.take(reads)).toBe(false);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          expect(yield* Queue.take(reads)).toBe(false);
          // Mesh Core pairs it, but its switch is unknown: it is not learned as if new. A command
          // reads the machines first, and the saved switch is applied before anything else.
          yield* follower.setEnabled(envA, true);
          expect(yield* until(changes, `enable ${envA}`)).toEqual([
            `disable ${envA}`,
            `enable ${envA}`,
          ]);
          yield* until(changes, `resume ${envA}`);
          expect(driver.calls.filter((call) => call !== "forward a false")).toEqual([
            "session a",
            "forward a true",
          ]);
        }),
      quickBackoff,
    );
  });

  it.live("starts the node again after a passing failure, and follows its machines", () => {
    let starts = 0;
    return run(
      fake({
        start: async () => {
          starts += 1;
          if (starts <= 2) throw nativeFailure("key_locked");
          return { forwardedDial: true };
        },
      }),
      stored(),
      ({ changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          expect(starts).toBe(3);
        }),
      quickBackoff,
    );
  });

  it.live("opens a node that closed again, with no machine's loop running", () => {
    let starts = 0;
    let reopened: () => void = () => undefined;
    const reopen = new Promise<void>((resolve) => (reopened = resolve));
    return run(
      fake({
        start: async () => {
          starts += 1;
          if (starts === 2) reopened();
          return { forwardedDial: true };
        },
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          yield* follower.start;
          expect(starts).toBe(1);
          // Nothing follows a machine; only the status stream sees the node close.
          driver.emitClosed();
          yield* Effect.promise(() => reopen);
          expect(starts).toBe(2);
        }),
      quickBackoff,
    );
  });

  it.effect("waits longer each time a node closes soon after it opened", () => {
    let starts = 0;
    let opened: () => void = () => undefined;
    const firstOpen = new Promise<void>((resolve) => (opened = resolve));
    return run(
      fake({
        start: async () => {
          starts += 1;
          opened();
          return { forwardedDial: true };
        },
      }),
      { machines: [], retired: [] },
      ({ driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          // Opened by the launch's foreground.
          yield* Effect.promise(() => firstOpen);
          yield* Effect.yieldNow;
          // Closed at once: reopened after the backoff's second step, not its first.
          driver.emitClosed();
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(1);
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(2);
          // Closed at once again: longer still.
          driver.emitClosed();
          yield* TestClock.adjust("3 seconds");
          expect(starts).toBe(2);
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(3);
          // Open a while, then closed: the backoff starts over.
          yield* TestClock.adjust("1 minute");
          driver.emitClosed();
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(4);
        }),
    );
  });

  it.effect("waits longer when a machine finds the node closed soon after it opened", () => {
    let starts = 0;
    let closed = false;
    let failed: () => void = () => undefined;
    const sawClosed = new Promise<void>((resolve) => (failed = resolve));
    return run(
      fake({
        start: async () => {
          starts += 1;
          closed = false;
          return { forwardedDial: true };
        },
        session: async () => {
          if (closed) {
            failed();
            throw nativeFailure("handle");
          }
          return guardedGrant;
        },
      }),
      stored(),
      ({ changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // The machine's next session finds the node gone before any status says so.
          closed = true;
          yield* TestClock.adjust("20 seconds");
          yield* Effect.promise(() => sawClosed);
          const before = starts;
          // Open less than its stable time: reopened after the backoff's second step.
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(before);
          yield* TestClock.adjust("1 second");
          expect(starts).toBe(before + 1);
        }),
    );
  });

  it.effect("opens nothing for a node found closed in the background", () => {
    let starts = 0;
    return run(
      fake({
        start: async () => {
          starts += 1;
          return { forwardedDial: true };
        },
        lifecycle: async () => ({ phase: "background", epoch: "1", listeners: [] }),
      }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `suspend ${envA}`);
          // Before any start, and after a command opened it: the background starts nothing.
          driver.emitClosed();
          yield* follower.forget(envB).pipe(Effect.ignore);
          const opened = starts;
          driver.emitClosed();
          yield* Effect.yieldNow;
          expect(starts).toBe(opened);
        }),
    );
  });

  it.effect("Start asks the node whether it is open, and opens one that closed", () => {
    let starts = 0;
    let open = true;
    return run(
      fake({
        start: async () => {
          starts += 1;
          open = true;
          return { forwardedDial: true };
        },
        nodeOpen: () => open,
      }),
      { machines: [], retired: [] },
      ({ follower }) =>
        Effect.gen(function* () {
          yield* follower.start;
          expect(starts).toBe(1);
          // Closed with nothing that noticed: Start still opens it.
          open = false;
          yield* follower.start;
          expect(starts).toBe(2);
        }),
    );
  });

  it.effect("Forget opens a node it finds closed and asks again", () => {
    let starts = 0;
    let forgets = 0;
    return run(
      fake({
        start: async () => {
          starts += 1;
          return { forwardedDial: true };
        },
        forget: async () => {
          forgets += 1;
          if (forgets === 1) throw nativeFailure("handle");
        },
        session: () => new Promise(() => undefined),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          yield* follower.start;
          const before = starts;
          expect(yield* follower.forget(envA, A)).toBe("forgotten");
          expect(starts).toBe(before + 1);
          expect(forgets).toBe(2);
          expect(current().machines).toEqual([]);
        }),
    );
  });

  it.live("reads the app's lifecycle again when the first read fails", () => {
    let lifecycleReads = 0;
    return run(
      fake({
        lifecycle: async () => {
          lifecycleReads += 1;
          if (lifecycleReads === 1) throw nativeFailure("internal");
          return { phase: "foreground", epoch: "2", listeners: [{ instanceId: A, port: 50_001 }] };
        },
      }),
      stored(),
      ({ changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          expect(lifecycleReads).toBe(2);
        }),
      quickBackoff,
    );
  });

  it.effect("confirms a denied forwarded dial with one session, then settles it", () => {
    let release: (answer: ExchangeAnswer) => void = () => undefined;
    let sessionsAsked = 0;
    return run(
      fake({
        // The second session is still out when the denial comes, and granted too late; the
        // session that confirms the denial is denied.
        session: () => {
          sessionsAsked += 1;
          if (sessionsAsked === 1) return Promise.resolve(guardedGrant);
          if (sessionsAsked === 2)
            return new Promise<ExchangeAnswer>((resolve) => (release = resolve));
          return Promise.reject(nativeFailure("denied"));
        },
      }),
      stored(),
      ({ follower, driver, snapshots, changes, sessions }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Queue.take(sessions);
          yield* follower.retry(envA);
          yield* Queue.take(sessions);
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "denied" });
          const latest = yield* verdictFor(snapshots, envA);
          expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
            /no longer accepts this device/,
          );
          release(guardedGrant);
          yield* TestClock.adjust("5 minutes");
          expect(sessionsAsked).toBe(3);
          expect(driver.calls.filter((call) => call === "forward a true")).toHaveLength(1);
        }),
    );
  });

  it.effect("shows a refused machine offline once a retry finds it offline, until a grant", () => {
    let answers = 0;
    return run(
      fake({
        session: async () => {
          answers += 1;
          if (answers === 1) {
            return {
              status: 200,
              body: JSON.stringify({
                bearerToken: "t",
                protocolVersions: [2],
                serverVersion: "0.1.9",
              }),
            };
          }
          return answers === 2 ? { status: 403, body: "" } : guardedGrant;
        },
      }),
      stored(),
      ({ follower, snapshots, changes }) =>
        Effect.gen(function* () {
          let latest = yield* verdictFor(snapshots, envA);
          // A 403 is offline, not a version skew: the verdict goes while the machine is suspended.
          yield* follower.retry(envA);
          yield* until(changes, `suspend ${envA}`);
          while (machineIn(latest, envA)?.unsupported !== undefined)
            latest = yield* Queue.take(snapshots);
          yield* follower.retry(envA);
          yield* until(changes, `resume ${envA}`);
        }),
    );
  });

  it.effect("follows a machine paired again after Forget from a clean slate", () => {
    let answers = 0;
    return run(
      fake({
        session: () => {
          answers += 1;
          return answers === 1
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant);
        },
      }),
      stored(),
      ({ follower, driver, snapshots, changes, stored: current }) =>
        Effect.gen(function* () {
          // It denied this phone, so its loop settled.
          yield* verdictFor(snapshots, envA);
          yield* follower.forget(envA);
          expect(current().machines).toEqual([]);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
          expect(current().machines.map((machine) => machine.environmentId)).toEqual([envA]);
          expect(answers).toBe(2);
        }),
    );
  });

  it.effect("shares one readiness wait per machine, however often it is retried", () => {
    let waitsAsked = 0;
    let ready: () => void = () => undefined;
    let asked: () => void = () => undefined;
    const firstAsked = new Promise<void>((resolve) => (asked = resolve));
    const reachable = new Promise<void>((resolve) => (ready = resolve));
    return run(
      fake({
        // A native wait cannot be cancelled: each one asked holds one of the machine's lanes.
        waitReady: () => {
          waitsAsked += 1;
          asked();
          return reachable;
        },
      }),
      stored(),
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => firstAsked);
          yield* follower.retry(envA);
          yield* follower.retry(envA);
          yield* follower.retry(envA);
          ready();
          yield* until(changes, `resume ${envA}`);
          expect(waitsAsked).toBe(1);
        }),
    );
  });

  it.effect("fails Forget for an environment it does not hold", () =>
    run(
      fake({ session: () => new Promise(() => undefined) }),
      stored(),
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower.forget(envB).pipe(Effect.flip);
          expect(failed).toMatchObject({
            _tag: "EnvironmentNotRegisteredError",
            environmentId: envB,
          });
          expect(current().machines).toHaveLength(1);
        }),
    ),
  );

  it.effect("binds a listener again at once only once, then backs off", () =>
    run(
      fake({
        setForwarding: async (_instanceId, on) => {
          if (on) throw nativeFailure("bind_failed");
        },
      }),
      stored(),
      ({ changes, sessions }) =>
        Effect.gen(function* () {
          yield* Queue.take(sessions);
          // The rebind is tried at once; it fails again, so the next session waits its backoff.
          yield* Queue.take(sessions);
          // Each turn suspends before forwarding and again as forwarding fails: four, then a pause.
          for (let suspended = 0; suspended < 4; suspended += 1) {
            yield* until(changes, `suspend ${envA}`);
          }
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(yield* Queue.size(sessions)).toBe(0);
          yield* TestClock.adjust("1 second");
          yield* Queue.take(sessions);
        }),
    ),
  );

  it.effect("stacks no readiness wait on one an earlier foreground left out", () => {
    let waitsAsked = 0;
    let asked: () => void = () => undefined;
    let cancel: () => void = () => undefined;
    const firstAsked = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        // A native wait runs to its end, then reports `cancelled` if the epoch moved meanwhile.
        waitReady: () => {
          waitsAsked += 1;
          if (waitsAsked > 1) return Promise.resolve();
          asked();
          return new Promise<void>(
            (_resolve, reject) => (cancel = () => reject(nativeFailure("cancelled"))),
          );
        },
      }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => firstAsked);
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [{ instanceId: A, port: 50_001 }],
          });
          yield* until(changes, `resume ${envA}`);
          // No second wait beside it: the session is asked straight away.
          expect(waitsAsked).toBe(1);
          cancel();
        }),
    );
  });

  it.effect("reads the descriptor again before the first grant after a failed session", () => {
    let sessionsAsked = 0;
    let descriptorsRead = 0;
    return run(
      fake({
        session: async () => {
          sessionsAsked += 1;
          return sessionsAsked === 1 ? { status: 403, body: "" } : guardedGrant;
        },
        // The machine's server is recreated under another environment before the retry.
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead === 1 ? envA : envB, "Studio");
        },
      }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `suspend ${envA}`);
          yield* follower.retry(envA);
          const seen = yield* until(changes, `resume ${envB}`);
          expect(seen).not.toContain(`resume ${envA}`);
          expect(current().retired.map((binding) => binding.environmentId)).toEqual([envA]);
        }),
    );
  });

  it.effect("keeps following a machine whose switch could not be saved off", () =>
    run(
      fake({ beforeSave: () => Promise.reject(nativeFailure("storage")) }),
      stored(),
      ({ follower, changes, sessions }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Queue.take(sessions);
          const failed = yield* follower.setEnabled(envA, false).pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshMachineStoreError" });
          // It is still on, so its sessions go on.
          yield* Queue.take(sessions);
        }),
    ),
  );

  const skewAnswer: ExchangeAnswer = {
    status: 409,
    body: JSON.stringify({
      code: "server_update_required",
      protocolVersions: [1],
      serverVersion: "0.1.9",
    }),
  };

  it.effect("lets the answer that lost the guard decide, though its event comes first", () => {
    let sessionsAsked = 0;
    let answer: (value: ExchangeAnswer) => void = () => undefined;
    return run(
      fake({
        session: () => {
          sessionsAsked += 1;
          if (sessionsAsked === 1) return Promise.resolve(guardedGrant);
          if (sessionsAsked === 2) return new Promise((resolve) => (answer = resolve));
          return new Promise(() => undefined);
        },
      }),
      stored(),
      ({ follower, driver, snapshots, changes, sessions }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Queue.take(sessions);
          yield* follower.retry(envA);
          yield* Queue.take(sessions);
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "guard_lost" });
          yield* until(changes, `suspend ${envA}`);
          answer(skewAnswer);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA)?.unsupported === undefined)
            latest = yield* Queue.take(snapshots);
          expect(machineIn(latest, envA)?.unsupported?.versionSkew).toMatchObject({
            behind: "server",
          });
          expect(sessionsAsked).toBe(2);
        }),
    );
  });

  it.effect("keeps a verdict through a lost-guard event that comes after it", () => {
    let sessionsAsked = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
        session: async (instanceId) => {
          if (instanceId === B) return guardedGrant;
          sessionsAsked += 1;
          return sessionsAsked === 1 ? guardedGrant : skewAnswer;
        },
      }),
      stored(),
      ({ follower, driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA)?.unsupported === undefined)
            latest = yield* Queue.take(snapshots);
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "guard_lost" });
          // Handled once a second machine, brought by the next status, forwards.
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "laptop" },
          ]);
          yield* until(changes, `resume ${envB}`);
          expect(sessionsAsked).toBe(2);
        }),
    );
  });

  it.effect(
    "finishes Forget in the registry once its removal is saved, even if interrupted",
    () => {
      let saving: () => void = () => undefined;
      let finish: () => void = () => undefined;
      const savingStarted = new Promise<void>((resolve) => (saving = resolve));
      const saved = new Promise<void>((resolve) => (finish = resolve));
      let saves = 0;
      return run(
        fake({
          session: () => new Promise(() => undefined),
          // The Forget's intent saves first; the save that drops the machine waits.
          beforeSave: () => {
            saves += 1;
            if (saves !== 2) return Promise.resolve();
            saving();
            return saved;
          },
        }),
        stored(),
        ({ follower, snapshots }) =>
          Effect.gen(function* () {
            // The launch's snapshot and the foreground's: nothing else applies one after them.
            yield* Queue.take(snapshots);
            yield* Queue.take(snapshots);
            const forgetting = yield* follower.forget(envA).pipe(Effect.forkChild);
            yield* Effect.promise(() => savingStarted);
            // Interrupted while the removal is being saved; the save then ends.
            forgetting.interruptUnsafe();
            finish();
            yield* Fiber.await(forgetting);
            let latest = yield* Queue.take(snapshots);
            while (machineIn(latest, envA) !== undefined) latest = yield* Queue.take(snapshots);
          }),
      );
    },
  );

  it.effect(
    "resumes a forwarding machine though a retry lands between its grant and its resume",
    () => {
      let reached: () => void = () => undefined;
      let open: () => void = () => undefined;
      const resuming = new Promise<void>((resolve) => (reached = resolve));
      const opened = new Promise<void>((resolve) => (open = resolve));
      let resumes = 0;
      return run(
        fake({
          beforeResume: () => {
            resumes += 1;
            if (resumes > 1) return Promise.resolve();
            reached();
            return opened;
          },
        }),
        stored(),
        ({ follower, changes }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => resuming);
            const retrying = yield* follower.retry(envA).pipe(Effect.forkChild);
            // The retry starts, and ends the loop held in its resume, before the resume can finish.
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            open();
            yield* Fiber.join(retrying);
            yield* until(changes, `resume ${envA}`);
          }),
      );
    },
  );

  it.effect("holds a machine being switched off, so a status meanwhile does not follow it", () => {
    let saving: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const savingStarted = new Promise<void>((resolve) => (saving = resolve));
    const saved = new Promise<void>((resolve) => (finish = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
        beforeSave: () => {
          saving();
          return saved;
        },
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* untilAll(changes, [`resume ${envA}`, `resume ${envB}`]);
          const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
          yield* Effect.promise(() => savingStarted);
          // A status while the switch is being saved; B's lost guard, after it, marks it handled.
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "laptop" },
          ]);
          driver.emitMachine({ instanceId: B, port: 50_002, reason: "guard_lost" });
          yield* until(changes, `resume ${envB}`);
          finish();
          yield* Fiber.join(switching);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
          expect(driver.forwarding.has(A)).toBe(false);
        }),
    );
  });

  it.effect(
    "finishes switching a machine off once the switch is saved, even if interrupted",
    () => {
      let saving: () => void = () => undefined;
      let finish: () => void = () => undefined;
      const savingStarted = new Promise<void>((resolve) => (saving = resolve));
      const saved = new Promise<void>((resolve) => (finish = resolve));
      return run(
        fake({
          beforeSave: () => {
            saving();
            return saved;
          },
        }),
        stored(),
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
            yield* Effect.promise(() => savingStarted);
            switching.interruptUnsafe();
            finish();
            yield* Fiber.await(switching);
            expect(yield* until(changes, `disable ${envA}`)).toContain(`suspend ${envA}`);
            expect(driver.forwarding.has(A)).toBe(false);
          }),
      );
    },
  );

  it.live("tries the registry's removal again until it lets a forgotten machine go", () =>
    run(
      // Four snapshots in a row keep it (Forget's own tries), then the fifth lets it go.
      fake({ session: () => new Promise(() => undefined), keptRemovals: 4 }),
      stored(),
      ({ follower, snapshots }) =>
        Effect.gen(function* () {
          // The launch's snapshot and the foreground's: nothing else applies one after them.
          yield* Queue.take(snapshots);
          yield* Queue.take(snapshots);
          const failed = yield* follower.forget(envA).pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "PlatformEnvironmentRemovalError" });
          // Dropped already, so the next Forget tries the removal again.
          yield* follower.forget(envA);
        }),
      quickBackoff,
    ),
  );

  it.effect("binds a denied machine's failed listener again without asking it again", () => {
    const ports = new Map([
      [A, 50_001],
      [B, 50_002],
    ]);
    return run(
      fake({
        ports,
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
        session: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envB}`);
          yield* verdictFor(snapshots, envA);
          ports.set(A, 50_011);
          driver.emitMachine({ instanceId: A, port: 0, reason: "unbound" });
          // Bound again, on its new port.
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA)?.profile.httpBaseUrl !== "http://127.0.0.1:50011")
            latest = yield* Queue.take(snapshots);
          // B's lost guard, handled after it, marks the unbound event done.
          driver.emitMachine({ instanceId: B, port: 50_002, reason: "guard_lost" });
          yield* until(changes, `resume ${envB}`);
          expect(driver.calls.filter((call) => call === "session a")).toHaveLength(1);
        }),
    );
  });

  it.effect("starts a node whose start failed for good only once per foreground", () => {
    let starts = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
          [C, 50_003],
        ]),
        start: () => {
          starts += 1;
          return Promise.reject(nativeFailure("state_unreadable"));
        },
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          { instanceId: C, environmentId: envC, label: "Desk", enabled: true },
        ],
        retired: [],
      },
      ({ changes }) =>
        Effect.gen(function* () {
          // Each machine's loop goes idle without starting the node itself.
          const seen = new Set<string>();
          while (seen.size < 3) {
            const change = yield* Queue.take(changes);
            if (change.startsWith("suspend ")) seen.add(change);
          }
          // At the foreground only: a launch does not open the node.
          expect(starts).toBe(1);
        }),
    );
  });

  it.effect("keeps a denial from a machine not learned yet across a foreground", () => {
    let laptopReads = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) => {
          if (instanceId === A) return descriptor(envA, "Studio");
          laptopReads += 1;
          throw nativeFailure("denied");
        },
      }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "laptop" },
          ]);
          // B's denial is read, then a background and a foreground; A forwarding again marks it.
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "guard_lost" });
          yield* until(changes, `resume ${envA}`);
          expect(laptopReads).toBe(1);
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [
              { instanceId: A, port: 50_001 },
              { instanceId: B, port: 50_002 },
            ],
          });
          yield* until(changes, `resume ${envA}`);
          expect(laptopReads).toBe(1);
        }),
    );
  });

  it.effect(
    "suspends on a late lost guard without refusing the grant after it, and asks again",
    () =>
      run(fake(), stored(), ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          const before = driver.calls.length;
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "guard_lost" });
          yield* until(changes, `suspend ${envA}`);
          // Not left for the next refresh: a fresh session, forwarding, and the end of the suspension.
          yield* until(changes, `resume ${envA}`);
          expect(driver.calls.slice(before)).toEqual(["session a", "forward a true"]);
        }),
      ),
  );

  it.effect("asks again at once only once after a move, then backs off", () => {
    let sessionsAsked = 0;
    let descriptorsRead = 0;
    return run(
      fake({
        // Every session brings a new token, and the descriptor flips between two environments.
        session: async () => {
          sessionsAsked += 1;
          return { ...guardedGrant, body: guardedGrant.body.replace("fresh", `t${sessionsAsked}`) };
        },
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead % 2 === 1 ? envA : envB, "Studio");
        },
      }),
      stored(),
      ({ sessions, saves }) =>
        Effect.gen(function* () {
          // The first grant finds it moved; asked again at once, it is found moved back.
          yield* Queue.take(sessions);
          yield* Queue.take(saves);
          yield* Queue.take(sessions);
          yield* Queue.take(saves);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          // Then it waits its backoff.
          expect(yield* Queue.size(sessions)).toBe(0);
          expect(descriptorsRead).toBe(3);
        }),
    );
  });

  /** Sessions that answer with a new token from the second on, as a restarted server does. */
  const rotating = () => {
    let asked = 0;
    return async (_instanceId?: string) => {
      asked += 1;
      return asked === 1
        ? guardedGrant
        : { ...guardedGrant, body: guardedGrant.body.replace("fresh", `t${asked}`) };
    };
  };

  /** A save that waits for the test, and says when it has begun. */
  const heldSave = () => {
    let begun: () => void = () => undefined;
    let release: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    return {
      started,
      release,
      beforeSave: () => {
        if (!first) return Promise.resolve();
        first = false;
        begun();
        return released;
      },
    };
  };

  it.effect("settles a denial on the machine's current environment when it moves meanwhile", () => {
    let descriptorsRead = 0;
    let denying = false;
    const granting = rotating();
    const save = heldSave();
    return run(
      fake({
        // Once the denial is sent, the machine denies the session that confirms it.
        session: (instanceId) =>
          denying ? Promise.reject(nativeFailure("denied")) : granting(instanceId),
        // The rotated token finds the machine's server recreated under another environment.
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead <= 2 ? envA : envB, "Studio");
        },
        beforeSave: save.beforeSave,
      }),
      stored(),
      ({ follower, driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          // A denial while the move is being saved: settled on the new binding; the retired one
          // stays suspended (the registry fake records any resume of it).
          yield* Effect.promise(() => save.started);
          denying = true;
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "denied" });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          save.release();
          yield* verdictFor(snapshots, envB);
        }),
    );
  });

  it.effect("resumes a machine only on its own registration, never on one left in its place", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Studio"),
        // Taking the retired environment over: the registry keeps the retired entry twice.
        keptReplacements: 2,
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          // Resumed once the registry holds B's own registration; never while the retired one stood.
          yield* until(changes, `resume ${envA}`);
        }),
    ),
  );

  it.effect("keeps a machine held while another command still holds it", () => {
    const save = heldSave();
    return run(fake({ beforeSave: save.beforeSave }), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // Switching it off holds it, and waits in its save.
        const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
        yield* Effect.promise(() => save.started);
        const sessions = driver.calls.filter((call) => call === "session a").length;
        // A hand-over holds it too, and lets go at once: not a claim that stands.
        const failed = yield* follower
          .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
          .pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "not_waiting" });
        for (let turn = 0; turn < 20; turn += 1) yield* Effect.yieldNow;
        // Still held by the switch: its loop did not start again mid-command.
        expect(driver.calls.filter((call) => call === "session a")).toHaveLength(sessions);
        save.release();
        yield* Fiber.join(switching);
        expect(driver.calls.filter((call) => call === "session a")).toHaveLength(sessions);
      }),
    );
  });

  it.effect("keeps following a machine that moved while it was being switched off", () => {
    let descriptorsRead = 0;
    const save = heldSave();
    return run(
      fake({
        session: rotating(),
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead <= 2 ? envA : envB, "Studio");
        },
        beforeSave: save.beforeSave,
      }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          yield* Effect.promise(() => save.started);
          // The switch is for the environment that is retiring; the machine, now elsewhere, goes on.
          const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
          // It holds the machine and waits for its loop, which is still saving the move.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          save.release();
          yield* Fiber.join(switching);
          yield* until(changes, `resume ${envB}`);
          // The switch is the retiring environment's, and it is stored with it.
          expect(current().retired).toEqual([
            { instanceId: A, environmentId: envA, label: "Studio", enabled: false },
          ]);
        }),
    );
  });

  it.effect("checks a first grant against a descriptor read after it", () => {
    let descriptorsRead = 0;
    return run(
      fake({
        // The server is recreated between the descriptor read and the session.
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead === 1 ? envA : envB, "Studio");
        },
      }),
      stored(),
      ({ changes, stored: current }) =>
        Effect.gen(function* () {
          const seen = yield* until(changes, `resume ${envB}`);
          expect(seen).not.toContain(`resume ${envA}`);
          expect(current().retired.map((binding) => binding.environmentId)).toEqual([envA]);
        }),
    );
  });

  it.effect("waits for a machine to be ready once a foreground, not at every refresh", () => {
    let waitsAsked = 0;
    return run(
      fake({
        waitReady: async () => {
          waitsAsked += 1;
        },
      }),
      stored(),
      ({ changes, sessions }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Queue.take(sessions);
          yield* TestClock.adjust("20 seconds");
          yield* Queue.take(sessions);
          yield* TestClock.adjust("20 seconds");
          yield* Queue.take(sessions);
          expect(waitsAsked).toBe(1);
        }),
    );
  });

  it.effect("leaves a machine with a verdict suspended: only a fresh grant ends a suspension", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
        session: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* verdictFor(snapshots, envA);
          // B forwarding again, after a lost guard, marks everything before it handled.
          const seen = yield* until(changes, `resume ${envB}`);
          driver.emitMachine({ instanceId: B, port: 50_002, reason: "guard_lost" });
          seen.push(...(yield* until(changes, `resume ${envB}`)));
          expect(seen).not.toContain(`resume ${envA}`);
        }),
    ),
  );

  it.effect("follows a machine paired again after a Forget whose status dropped it", () => {
    let announce: () => void = () => undefined;
    let answers = 0;
    return run(
      fake({
        session: () => {
          answers += 1;
          return answers === 1
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant);
        },
        // Mesh Core forgets it and says so in its next status, while Forget is still saving.
        forget: async () => announce(),
      }),
      stored(),
      ({ follower, driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          announce = () => driver.emitPaired([]);
          yield* verdictFor(snapshots, envA);
          yield* follower.forget(envA);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
        }),
    );
  });

  it.effect("starts a node a status shows open, though its start had failed for good", () => {
    let starts = 0;
    return run(
      fake({
        start: () => {
          starts += 1;
          // Settings repairs it after the foreground's start failed.
          return starts === 1
            ? Promise.reject(nativeFailure("state_unreadable"))
            : Promise.resolve({ forwardedDial: true });
        },
      }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `suspend ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
          expect(starts).toBe(2);
        }),
    );
  });

  it.effect("lets everything go at a foreground that came with no background before it", () =>
    run(fake(), stored(), ({ driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        driver.emitLifecycle({
          phase: "foreground",
          epoch: "3",
          listeners: [{ instanceId: A, port: 50_001 }],
        });
        yield* until(changes, `suspend ${envA}`);
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("suspends a live machine as its verdict comes", () => {
    let sessionsAsked = 0;
    return run(
      fake({
        session: () => {
          sessionsAsked += 1;
          return sessionsAsked === 1
            ? Promise.resolve(guardedGrant)
            : Promise.reject(nativeFailure("denied"));
        },
      }),
      stored(),
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "denied" });
          yield* until(changes, `suspend ${envA}`);
          yield* verdictFor(snapshots, envA);
        }),
    );
  });

  it.live("installs a verdict the registry could not take at first, without asking again", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Studio"),
        session: () => Promise.reject(nativeFailure("denied")),
        // Taking the retired environment over: the registry keeps the retired entry three times.
        keptReplacements: 3,
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ driver, installs }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          let latest = yield* Queue.take(installs);
          while (
            latest.get(envA)?.connectionId !== `mesh:${B}` ||
            latest.get(envA)?.blocked !== true
          )
            latest = yield* Queue.take(installs);
          expect(driver.calls.filter((call) => call === "session b")).toHaveLength(1);
        }),
      quickBackoff,
    ),
  );

  it.effect(
    "binds a listener that failed while it was being switched off, once switched on",
    () => {
      const save = heldSave();
      return run(fake({ beforeSave: save.beforeSave }), stored(), ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
          yield* Effect.promise(() => save.started);
          // The listener fails while the switch is held; native refuses sessions on it until bound.
          driver.emitMachine({ instanceId: A, port: 0, reason: "unbound" });
          // Handled while the switch still holds the machine.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          save.release();
          yield* Fiber.join(switching);
          yield* follower.setEnabled(envA, true);
          yield* until(changes, `resume ${envA}`);
        }),
      );
    },
  );

  it.effect("asks a machine with a version skew again at the next foreground", () =>
    run(
      fake({
        session: async () => ({
          status: 200,
          body: JSON.stringify({ bearerToken: "t", protocolVersions: [2], serverVersion: "0.1.9" }),
        }),
      }),
      stored(),
      ({ driver, snapshots, sessions }) =>
        Effect.gen(function* () {
          yield* Queue.take(sessions);
          yield* verdictFor(snapshots, envA);
          // The machine may have been updated meanwhile.
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [{ instanceId: A, port: 50_001 }],
          });
          yield* Queue.take(sessions);
        }),
    ),
  );

  it.live("forwards for a machine only once the registry holds its own registration", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Studio"),
        // Taking the retired environment over: the registry keeps the retired entry three times,
        // through the turn's own check, so that turn may not forward.
        keptReplacements: 3,
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
        }),
      quickBackoff,
    ),
  );

  it.effect("follows a denied machine paired again, though no status listed it before", () => {
    let answers = 0;
    return run(
      fake({
        session: () => {
          answers += 1;
          return answers === 1
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(guardedGrant);
        },
      }),
      stored(),
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* verdictFor(snapshots, envA);
          // Dropped (forgotten or reset on Mesh Core's side) before any status listed it, then
          // paired again.
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([]);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
          expect(answers).toBe(2);
        }),
    );
  });

  it.effect("follows a machine again when its switch-off is interrupted before it is saved", () => {
    let descriptorsRead = 0;
    const save = heldSave();
    return run(
      fake({
        session: rotating(),
        // The rotated token's descriptor read finds a new label: the loop saves it, held.
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(envA, descriptorsRead <= 2 ? "Studio" : "Studio 2");
        },
        beforeSave: save.beforeSave,
      }),
      stored(),
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          yield* Effect.promise(() => save.started);
          // The switch-off waits for the loop's save, and is interrupted there.
          const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          switching.interruptUnsafe();
          save.release();
          yield* Fiber.await(switching);
          yield* until(changes, `resume ${envA}`);
        }),
    );
  });

  it.effect("keeps a retired binding's switch off when a machine takes its environment over", () =>
    run(
      fake({ ports: new Map([[B, 50_002]]), descriptor: async () => descriptor(envA, "Studio") }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ follower, driver, changes, saves }) =>
        Effect.gen(function* () {
          yield* follower.setEnabled(envA, false);
          yield* until(changes, `disable ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          // The switch is stored with the retired binding first, then the takeover.
          let taken = yield* Queue.take(saves);
          expect(taken.retired).toEqual([
            { instanceId: A, environmentId: envA, label: "Studio", enabled: false },
          ]);
          taken = yield* Queue.take(saves);
          expect(taken.machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: false },
          ]);
        }),
    ),
  );

  it.effect("opens no node in a cold start in the background, only at the foreground", () => {
    let starts = 0;
    return run(
      fake({
        start: async () => {
          starts += 1;
          return { forwardedDial: true };
        },
        lifecycle: async () => ({ phase: "background", epoch: "1", listeners: [] }),
      }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          // The background is handled: the stored machine is suspended, and nothing started.
          yield* until(changes, `suspend ${envA}`);
          expect(starts).toBe(0);
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "2",
            listeners: [{ instanceId: A, port: 50_001 }],
          });
          yield* until(changes, `resume ${envA}`);
          expect(starts).toBe(1);
        }),
    );
  });

  it.effect("finishes a Forget a kill cut short at the foreground, never in a background", () => {
    let starts = 0;
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({
        cleaned,
        start: async () => {
          starts += 1;
          return { forwardedDial: true };
        },
        lifecycle: async () => ({ phase: "background", epoch: "1", listeners: [] }),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true, forgetting: true },
        ],
        retired: [],
      },
      ({ follower, driver, changes, saves }) =>
        Effect.gen(function* () {
          // The background is handled: listed as unfinished, and nothing opened or forgotten.
          yield* until(changes, `suspend ${envA}`);
          expect(
            (yield* SubscriptionRef.get(follower.forgetting)).map(
              (binding) => binding.environmentId,
            ),
          ).toEqual([envA]);
          expect(starts).toBe(0);
          expect(driver.calls).not.toContain("forget a");
          driver.emitLifecycle({ phase: "foreground", epoch: "2", listeners: [] });
          let saved = yield* Queue.take(saves);
          while (saved.machines.length > 0 || saved.forgetting !== undefined) {
            saved = yield* Queue.take(saves);
          }
          expect(starts).toBe(1);
          expect(driver.calls).toContain("forget a");
          expect(cleaned.has(envA)).toBe(true);
        }),
    );
  });

  it.effect("stops forwarding when a new token's descriptor cannot be read", () => {
    let descriptorsRead = 0;
    return run(
      fake({
        session: rotating(),
        // Read before and after the first grant; the rotated token's read fails.
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptorsRead <= 2 ? descriptor(envA, "Studio") : { status: 503, body: "" };
        },
      }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          yield* until(changes, `suspend ${envA}`);
          expect(driver.forwarding.has(A)).toBe(false);
        }),
    );
  });

  it.effect("confirms a late denial with one session: a machine that still accepts goes on", () =>
    run(fake(), stored(), ({ driver, snapshots, changes, sessions }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        yield* Queue.take(sessions);
        // From before a Forget and a new pairing, say: suspended at once, then asked once.
        driver.emitMachine({ instanceId: A, port: 50_001, reason: "denied" });
        yield* until(changes, `suspend ${envA}`);
        yield* Queue.take(sessions);
        yield* until(changes, `resume ${envA}`);
        const latest = yield* Queue.take(snapshots);
        expect(machineIn(latest, envA)?.unsupported).toBeUndefined();
      }),
    ),
  );

  it.effect("stops forwarding at a new token, though the check that follows is cut short", () => {
    let descriptorsRead = 0;
    let asked: () => void = () => undefined;
    const rotatedRead = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        session: rotating(),
        // Read before and after the first grant; the rotated token's read never ends, and every
        // later one fails.
        descriptor: (): Promise<ExchangeAnswer> => {
          descriptorsRead += 1;
          if (descriptorsRead <= 2) return Promise.resolve(descriptor(envA, "Studio"));
          if (descriptorsRead === 3) {
            asked();
            return new Promise(() => undefined);
          }
          return Promise.resolve({ status: 503, body: "" });
        },
      }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.retry(envA);
          yield* Effect.promise(() => rotatedRead);
          // Retry cuts the check short; the next loop's read fails.
          yield* follower.retry(envA);
          yield* until(changes, `suspend ${envA}`);
          expect(driver.forwarding.has(A)).toBe(false);
        }),
    );
  });

  it.effect(
    "keeps a retired environment's switch off when its own machine comes back to it",
    () => {
      let descriptorsRead = 0;
      return run(
        fake({
          session: rotating(),
          // Read twice for the first grant in env A, twice more in env B, then env A again.
          descriptor: async () => {
            descriptorsRead += 1;
            return descriptor(descriptorsRead <= 2 || descriptorsRead >= 5 ? envA : envB, "Studio");
          },
        }),
        stored(),
        ({ follower, driver, changes, saves, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* follower.retry(envA);
            yield* until(changes, `resume ${envB}`);
            // Env A is retired now; the user switches it off.
            yield* follower.setEnabled(envA, false);
            yield* until(changes, `disable ${envA}`);
            driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
            driver.emitLifecycle({
              phase: "foreground",
              epoch: "4",
              listeners: [{ instanceId: A, port: 50_001 }],
            });
            let latest = yield* Queue.take(saves);
            while (latest.machines[0]?.environmentId !== envA) latest = yield* Queue.take(saves);
            expect(current().machines).toEqual([
              { instanceId: A, environmentId: envA, label: "Studio", enabled: false },
            ]);
          }),
      );
    },
  );

  it.effect("starts no node for a Retry before the first foreground", () => {
    let starts = 0;
    return run(
      fake({
        start: async () => {
          starts += 1;
          return { forwardedDial: true };
        },
        lifecycle: async () => ({ phase: "background", epoch: "1", listeners: [] }),
      }),
      stored(),
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `suspend ${envA}`);
          yield* follower.retry(envA);
          yield* until(changes, `retry ${envA}`);
          // Whatever Retry set going has had its turn.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(starts).toBe(0);
        }),
    );
  });

  it.effect(
    "suspends a machine whose listener failed before its port goes, though it is held",
    () => {
      const save = heldSave();
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
          ]),
          descriptor: async (instanceId) =>
            instanceId === A ? descriptor(envA, "Studio") : descriptor(envB, "Laptop"),
          beforeSave: save.beforeSave,
        }),
        {
          machines: [
            { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
            { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          ],
          retired: [],
        },
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* untilAll(changes, [`resume ${envA}`, `resume ${envB}`]);
            // A is held while its switch-off is saved, and still live, when its listener fails.
            const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
            yield* Effect.promise(() => save.started);
            driver.emitMachine({ instanceId: A, port: 0, reason: "unbound" });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            // B's refresh applies a snapshot in that window: A must not show live on the placeholder.
            yield* TestClock.adjust("20 seconds");
            yield* until(changes, `resume ${envB}`);
            save.release();
            yield* Fiber.join(switching);
          }),
      );
    },
  );

  it.effect("follows a machine that waited on an environment once its holder is forgotten", () => {
    let asked: () => void = () => undefined;
    const claimRead = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // B, paired again under a new identity, reports the environment A still holds.
        descriptor: async (instanceId) => {
          if (instanceId === B) asked();
          return descriptor(envA, "Studio");
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* Effect.promise(() => claimRead);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          yield* follower.forget(envA);
          yield* until(changes, `resume ${envA}`);
          expect(current().machines.map((machine) => machine.instanceId)).toEqual([B]);
        }),
    );
  });

  it.effect("keeps a retired binding's switch off across launches", () =>
    run(
      fake({ ports: new Map() }),
      {
        machines: [],
        retired: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: false }],
      },
      ({ changes }) => until(changes, `disable ${envA}`).pipe(Effect.asVoid),
    ),
  );

  it.effect(
    "tells an inherited listener to refuse at once, though the store cannot be read",
    () => {
      let refused: () => void = () => undefined;
      const told = new Promise<void>((resolve) => (refused = resolve));
      return run(
        fake({
          // A JavaScript reload left A's listener forwarding; the phone is locked, too.
          inherited: [A],
          unreadable: 100,
          setForwarding: async (_instanceId, on) => {
            if (!on) refused();
          },
        }),
        stored(),
        ({ driver }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => told);
            // The fake marks it refusing once that call returns.
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(driver.forwarding.has(A)).toBe(false);
          }),
      );
    },
  );

  it.effect("lets no machine claim an environment whose removal is still under way", () => {
    let asked: () => void = () => undefined;
    const claimRead = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // B, paired while A is being forgotten, reports A's environment.
        descriptor: async (instanceId) => {
          if (instanceId === B) asked();
          return descriptor(envA, "Studio");
        },
        session: () => new Promise(() => undefined),
        // The registry keeps the forgotten entry through every try.
        keptRemovals: 100,
      }),
      stored(),
      ({ follower, driver, saves, stored: current }) =>
        Effect.gen(function* () {
          const forgetting = yield* follower.forget(envA).pipe(Effect.flip, Effect.forkChild);
          // A has left the store; its registry entry is still there, and Forget is backing off.
          let latest = yield* Queue.take(saves);
          while (latest.machines.length > 0) latest = yield* Queue.take(saves);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* Effect.promise(() => claimRead);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(current().machines).toEqual([]);
          yield* TestClock.adjust("1 minute");
          expect(yield* Fiber.join(forgetting)).toMatchObject({
            _tag: "PlatformEnvironmentRemovalError",
          });
        }),
    );
  });

  it.effect("handles a background while the node's start hangs", () => {
    let starting: () => void = () => undefined;
    const startAsked = new Promise<void>((resolve) => (starting = resolve));
    return run(
      fake({
        // The foreground's start never ends.
        start: () => {
          starting();
          return new Promise(() => undefined);
        },
      }),
      stored(),
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => startAsked);
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          yield* until(changes, `suspend ${envA}`);
        }),
    );
  });

  it.effect(
    "stops a machine whose turn a Retry gives up, so the failure after it leaves it refusing",
    () => {
      let sessionsAsked = 0;
      return run(
        fake({
          session: () => {
            sessionsAsked += 1;
            if (sessionsAsked === 1) return Promise.resolve(guardedGrant);
            // The refresh is still out when Retry comes; the session that replaces it fails.
            if (sessionsAsked === 2) return new Promise<ExchangeAnswer>(() => undefined);
            return Promise.reject(nativeFailure("unavailable"));
          },
        }),
        stored(),
        ({ follower, driver, changes, sessions }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* Queue.take(sessions);
            yield* TestClock.adjust("20 seconds");
            yield* Queue.take(sessions);
            yield* follower.retry(envA);
            yield* until(changes, `suspend ${envA}`);
            yield* Queue.take(sessions);
            // The failure after it finds the listener refusing, and leaves it so.
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(driver.forwarding.has(A)).toBe(false);
          }),
      );
    },
  );

  it.live("keeps a retired environment reserved while its removal has not gone through", () => {
    let asked: () => void = () => undefined;
    const claimRead = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async (instanceId) => {
          if (instanceId === B) asked();
          return descriptor(envA, "Studio");
        },
        session: () => new Promise(() => undefined),
        // The registry keeps the forgotten binding through every try.
        keptRemovals: 100,
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower.forget(envA).pipe(Effect.flip);
          expect(failed).toMatchObject({
            _tag: "PlatformEnvironmentRemovalError",
          });
          // B, paired now, reports that environment: it waits, not taking A's data.
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* Effect.promise(() => claimRead);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(current().machines).toEqual([]);
        }),
      quickBackoff,
    );
  });

  it.effect(
    "switches the machine that took a retired environment over while the switch saved",
    () => {
      let saving: () => void = () => undefined;
      let finish: () => void = () => undefined;
      const savingStarted = new Promise<void>((resolve) => (saving = resolve));
      const saved = new Promise<void>((resolve) => (finish = resolve));
      let first = true;
      return run(
        fake({
          ports: new Map([[B, 50_002]]),
          descriptor: async () => descriptor(envA, "Studio"),
          session: () => new Promise(() => undefined),
          // The takeover's save is held; the switch-off's waits behind it.
          beforeSave: () => {
            if (!first) return Promise.resolve();
            first = false;
            saving();
            return saved;
          },
        }),
        { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
        ({ follower, driver, stored: current }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([{ instanceId: B, name: "studio" }]);
            yield* Effect.promise(() => savingStarted);
            const switching = yield* follower.setEnabled(envA, false).pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            finish();
            yield* Fiber.join(switching);
            expect(current().machines).toEqual([
              { instanceId: B, environmentId: envA, label: "Studio", enabled: false },
            ]);
          }),
      );
    },
  );

  it.effect(
    "leaves nothing forwarding once it is gone, though a forward was still being asked",
    () => {
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => (release = resolve));
      let asked: () => void = () => undefined;
      const forwardAsked = new Promise<void>((resolve) => (asked = resolve));
      return run(
        fake({
          setForwarding: async (_instanceId, on) => {
            if (!on) return;
            asked();
            await released;
          },
        }),
        stored(),
        () =>
          Effect.gen(function* () {
            // The test ends, and the follower with it, while its forward is still being asked;
            // that forward lands on the way out. `run` checks nothing forwards afterwards.
            yield* Effect.promise(() => forwardAsked);
            release();
          }),
      );
    },
  );

  it.effect("lets Retry lift a verdict the connection reached itself", () =>
    run(fake(), stored(), ({ follower, changes, refuse }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // An incompatible configuration, say: the registry keeps it through every registration.
        yield* refuse(envA);
        yield* until(changes, `refuse ${envA}`);
        yield* follower.retry(envA);
        yield* until(changes, `clear ${envA}`);
      }),
    ),
  );

  it.effect(
    "asks again about a verdict the connection reached itself once the server restarts",
    () =>
      run(fake({ session: rotating() }), stored(), ({ changes, refuse }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* refuse(envA);
          yield* until(changes, `refuse ${envA}`);
          // The refresh brings a new token: the server was restarted, perhaps updated.
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `clear ${envA}`);
        }),
      ),
  );

  it.effect("shows a machine's own verdict over one the connection reached itself", () => {
    let denying = false;
    return run(
      fake({
        session: async () => {
          if (denying) throw nativeFailure("denied");
          return guardedGrant;
        },
      }),
      stored(),
      ({ snapshots, changes, refuse }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* refuse(envA);
          yield* until(changes, `refuse ${envA}`);
          denying = true;
          yield* TestClock.adjust("20 seconds");
          // The connection's own verdict goes first, so the registry shows the machine's denial.
          const latest = yield* verdictFor(snapshots, envA);
          expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
            /no longer accepts this device/,
          );
          yield* until(changes, `clear ${envA}`);
        }),
    );
  });

  it.effect("keeps a machine's own verdict when the machine gives it again", () =>
    run(
      fake({ descriptor: () => Promise.reject(nativeFailure("denied")), dedupes: true }),
      stored(),
      ({ follower, snapshots, changes, entries }) =>
        Effect.gen(function* () {
          yield* verdictFor(snapshots, envA);
          yield* Queue.takeAll(changes);
          // Denied again: the registry skips the same snapshot, so nothing may clear the verdict.
          yield* follower.retry(envA);
          yield* until(changes, `suspend ${envA}`);
          yield* until(changes, "reconcile");
          expect((yield* SubscriptionRef.get(entries)).get(envA)?.unsupportedReason).toBeDefined();
        }),
    ),
  );

  it.effect("shows a machine's denial again over a verdict the connection reached since", () =>
    run(
      fake({ descriptor: () => Promise.reject(nativeFailure("denied")), dedupes: true }),
      stored(),
      ({ follower, snapshots, changes, entries, refuse }) =>
        Effect.gen(function* () {
          yield* verdictFor(snapshots, envA);
          yield* refuse(envA);
          yield* until(changes, `refuse ${envA}`);
          // Denied again: the connection's verdict is cleared, and the registry, which skips a
          // snapshot it has applied, is given one without the denial before the denial itself.
          yield* follower.retry(envA);
          yield* until(changes, `clear ${envA}`);
          yield* until(changes, "reconcile");
          yield* until(changes, "reconcile");
          expect((yield* SubscriptionRef.get(entries)).get(envA)?.unsupportedReason).toMatch(
            /no longer accepts this device/,
          );
        }),
    ),
  );

  it.effect(
    "clears the connection's verdict at the grant after switching on, beside a denial",
    () => {
      let denying = true;
      return run(
        fake({
          descriptor: async () => {
            if (denying) throw nativeFailure("denied");
            return descriptor(envA, "Studio");
          },
        }),
        stored(),
        ({ follower, snapshots, changes, entries, refuse }) =>
          Effect.gen(function* () {
            yield* verdictFor(snapshots, envA);
            yield* refuse(envA);
            yield* until(changes, `refuse ${envA}`);
            yield* follower.setEnabled(envA, false);
            // Both verdicts stand as it is switched on: the platform's registration is refused, so
            // the registry keeps the connection's. The grant that follows, with the same token,
            // clears it.
            denying = false;
            yield* follower.setEnabled(envA, true);
            yield* until(changes, `clear ${envA}`);
            expect(
              (yield* SubscriptionRef.get(entries)).get(envA)?.unsupportedReason,
            ).toBeUndefined();
          }),
      );
    },
  );

  it.effect("connects a machine whose new name could not be saved", () =>
    run(
      fake({
        descriptor: async () => descriptor(envA, "Studio 2"),
        beforeSave: () => Promise.reject(new Error("locked")),
      }),
      stored(),
      ({ changes }) => until(changes, `resume ${envA}`).pipe(Effect.asVoid),
    ),
  );

  it.effect("hands Forget of an environment it does not hold to the registry", () =>
    run(fake({ session: () => new Promise(() => undefined) }), stored(), ({ follower, changes }) =>
      Effect.gen(function* () {
        const failed = yield* follower.forget(envB).pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "EnvironmentNotRegisteredError" });
        yield* until(changes, `remove ${envB}`);
      }),
    ),
  );

  it.effect(
    "tells an inherited listener to refuse while a status waits on the store's read",
    () => {
      let report: () => void = () => undefined;
      const reported = new Promise<void>((resolve) => (report = resolve));
      let refused: () => void = () => undefined;
      const told = new Promise<void>((resolve) => (refused = resolve));
      return run(
        fake({
          inherited: [A],
          // The first read fails, and startup's next waits a second.
          unreadable: 1,
          // The lifecycle report comes after a status.
          lifecycle: async () => {
            await reported;
            return {
              phase: "foreground",
              epoch: "2",
              listeners: [{ instanceId: A, port: 50_001 }],
            };
          },
          setForwarding: async (_instanceId, on) => {
            if (!on) refused();
          },
        }),
        stored(),
        ({ driver, reads }) =>
          Effect.gen(function* () {
            expect(yield* Queue.take(reads)).toBe(false);
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([{ instanceId: A, name: "studio" }]);
            report();
            // Told with the clock still: the status did not wait out startup's pause.
            yield* Effect.promise(() => told);
          }),
      );
    },
  );

  it.live("keeps a Forget the registry could not finish, and finishes it at the next launch", () =>
    Effect.gen(function* () {
      let left: MeshMachinesDocument = { machines: [], retired: [] };
      yield* run(
        fake({ session: () => new Promise(() => undefined), keptRemovals: 100 }),
        stored(),
        ({ follower, stored: current }) =>
          Effect.gen(function* () {
            const failed = yield* follower.forget(envA).pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "PlatformEnvironmentRemovalError" });
            left = current();
          }),
        quickBackoff,
      );
      expect(left).toEqual({
        machines: [],
        retired: [],
        forgetting: [{ instanceId: A, environmentId: envA, label: "Studio" }],
      });
      // The next launch registers it again, then lets it go, data and all.
      const cleaned = new Set<EnvironmentId>();
      yield* run(
        fake({ session: () => new Promise(() => undefined), cleaned }),
        left,
        ({ snapshots, saves }) =>
          Effect.gen(function* () {
            expect(machineIn(yield* Queue.take(snapshots), envA)?.suspended).toBe(true);
            expect(machineIn(yield* Queue.take(snapshots), envA)).toBeUndefined();
            expect(yield* Queue.take(saves)).toEqual({ machines: [], retired: [] });
            expect(cleaned.has(envA)).toBe(true);
          }),
        quickBackoff,
      );
    }),
  );

  it.effect("lets a waiting machine in once a removal Forget gave up on goes through", () => {
    let keep = true;
    let asked: () => void = () => undefined;
    const claimRead = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
          [C, 50_003],
        ]),
        // B, paired while A is being forgotten, reports A's environment.
        descriptor: async (instanceId) => {
          if (instanceId === B) asked();
          return instanceId === C ? descriptor(envC, "Laptop") : descriptor(envA, "Studio");
        },
        keepsRemoval: () => keep,
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ follower, driver, changes, saves }) =>
        Effect.gen(function* () {
          yield* untilAll(changes, [`resume ${envA}`, `resume ${envC}`]);
          const forgetting = yield* follower.forget(envA).pipe(Effect.flip, Effect.forkChild);
          let latest = yield* Queue.take(saves);
          while (latest.machines.length > 1) latest = yield* Queue.take(saves);
          driver.emitPaired([
            { instanceId: B, name: "studio" },
            { instanceId: C, name: "laptop" },
          ]);
          yield* Effect.promise(() => claimRead);
          yield* TestClock.adjust("1 minute");
          expect(yield* Fiber.join(forgetting)).toMatchObject({
            _tag: "PlatformEnvironmentRemovalError",
          });
          // C's next refresh applies a snapshot, and this time the registry lets A's entry go.
          keep = false;
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `resume ${envA}`);
        }),
    );
  });

  it.live("keeps a Forget the registry could not finish while another machine is learned", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) =>
          instanceId === B ? descriptor(envB, "Laptop") : descriptor(envA, "Studio"),
        session: () => new Promise(() => undefined),
        keptRemovals: 100,
      }),
      stored(),
      ({ follower, driver, saves, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower.forget(envA).pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "PlatformEnvironmentRemovalError" });
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          let latest = yield* Queue.take(saves);
          while (latest.machines.length === 0) latest = yield* Queue.take(saves);
          expect(current().forgetting).toEqual([
            { instanceId: A, environmentId: envA, label: "Studio" },
          ]);
        }),
      quickBackoff,
    ),
  );

  it.effect("finishes a removal it began, though the loop that applied it ends meanwhile", () => {
    let keep = true;
    const cleaned = new Set<EnvironmentId>();
    let removing: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const removalBegun = new Promise<void>((resolve) => (removing = resolve));
    const removalHeld = new Promise<void>((resolve) => (finish = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [C, 50_003],
        ]),
        descriptor: async (instanceId) =>
          instanceId === C ? descriptor(envC, "Laptop") : descriptor(envA, "Studio"),
        keepsRemoval: () => keep,
        cleaned,
        duringRemoval: () => {
          removing();
          return removalHeld;
        },
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ follower, changes }) =>
        Effect.gen(function* () {
          yield* untilAll(changes, [`resume ${envA}`, `resume ${envC}`]);
          const forgetting = yield* follower.forget(envA).pipe(Effect.flip, Effect.forkChild);
          // A step at a time: each backoff is asked only once the try before it has failed.
          for (let step = 0; step < 6; step += 1) yield* TestClock.adjust("10 seconds");
          expect(yield* Fiber.join(forgetting)).toMatchObject({
            _tag: "PlatformEnvironmentRemovalError",
          });
          // C's next refresh applies a snapshot, and the registry begins removing A's entry.
          keep = false;
          yield* TestClock.adjust("20 seconds");
          yield* Effect.promise(() => removalBegun);
          // A Retry ends C's loop while the registry is between the entry and the data.
          const retrying = yield* follower.retry(envC).pipe(Effect.forkChild);
          // Released only once the Retry has had time to end that loop.
          for (let turn = 0; turn < 20; turn += 1) yield* Effect.yieldNow;
          finish();
          yield* Fiber.join(retrying);
          expect(cleaned.has(envA)).toBe(true);
          // The turn it gave up stopped the machine.
          yield* until(changes, `suspend ${envC}`);
        }),
    );
  });

  it.effect(
    "stops a machine whose refresh a switch-off gives up, though the switch is not saved",
    () => {
      let sessionsAsked = 0;
      return run(
        fake({
          session: () => {
            sessionsAsked += 1;
            if (sessionsAsked === 1) return Promise.resolve(guardedGrant);
            // The refresh is still out when the switch goes off; the session after it fails.
            if (sessionsAsked === 2) return new Promise<ExchangeAnswer>(() => undefined);
            return Promise.reject(nativeFailure("unavailable"));
          },
          beforeSave: () => Promise.reject(new Error("locked")),
        }),
        stored(),
        ({ follower, driver, changes, sessions }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* Queue.take(sessions);
            yield* TestClock.adjust("20 seconds");
            yield* Queue.take(sessions);
            const failed = yield* follower.setEnabled(envA, false).pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "MeshMachineStoreError" });
            yield* Queue.take(sessions);
            // The failure after it finds the listener refusing, and leaves it so.
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect(driver.forwarding.has(A)).toBe(false);
          }),
      );
    },
  );

  it.effect(
    "lets Retry lift the connection's own verdict once a verdict of its own has gone",
    () => {
      let skewed = false;
      return run(
        fake({
          // Once skewed, the machine answers with no shared version; the same token otherwise.
          session: async () =>
            skewed
              ? {
                  status: 200,
                  body: JSON.stringify({
                    bearerToken: "fresh",
                    protocolVersions: [9],
                    forwardedGuard: true,
                  }),
                }
              : guardedGrant,
        }),
        stored(),
        ({ follower, snapshots, changes, refuse }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* refuse(envA);
            yield* until(changes, `refuse ${envA}`);
            skewed = true;
            yield* TestClock.adjust("20 seconds");
            yield* verdictFor(snapshots, envA);
            // Updated, the machine shares a version again; Retry asks it, with the same token.
            skewed = false;
            yield* follower.retry(envA);
            yield* until(changes, `clear ${envA}`);
          }),
      );
    },
  );

  it.effect(
    "saves a Forget's intent before Mesh Core is told, and never follows it meanwhile",
    () => {
      let forgetting = true;
      return run(
        fake({
          forget: () =>
            forgetting ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        }),
        stored(),
        ({ follower, changes, driver, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            const failed = yield* follower.forget(envA, A).pipe(Effect.flip);
            expect(failed).toMatchObject({ code: "unavailable" });
            expect(current().machines).toEqual([
              {
                instanceId: A,
                environmentId: envA,
                label: "Studio",
                enabled: true,
                forgetting: true,
              },
            ]);
            // Marked, it is not followed again, even on Retry.
            const sessions = driver.calls.filter((call) => call === "session a").length;
            yield* follower.retry(envA);
            yield* TestClock.adjust("20 seconds");
            expect(driver.calls.filter((call) => call === "session a").length).toBe(sessions);
            forgetting = false;
          }),
      );
    },
  );

  it.effect("finishes at launch a Forget a kill cut short, data and all", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({ cleaned }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true, forgetting: true },
        ],
        retired: [],
      },
      ({ driver, saves }) =>
        Effect.gen(function* () {
          let saved = yield* Queue.take(saves);
          while (saved.machines.length > 0 || saved.forgetting !== undefined) {
            saved = yield* Queue.take(saves);
          }
          expect(driver.calls).toContain("forget a");
          expect(driver.calls).not.toContain("session a");
          expect(cleaned.has(envA)).toBe(true);
        }),
    );
  });

  it.effect("shows a Forget Mesh Core refused as unfinished, and finishes it when asked", () => {
    let refusing = true;
    let refused: () => void = () => undefined;
    const refusal = new Promise<void>((resolve) => (refused = resolve));
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({
        cleaned,
        session: () => new Promise(() => undefined),
        forget: () => {
          if (!refusing) return Promise.resolve();
          refused();
          return Promise.reject(nativeFailure("locked"));
        },
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true, forgetting: true },
        ],
        retired: [],
      },
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          // The launch's try is refused: the machine stays marked, unfollowed, and listed.
          yield* Effect.promise(() => refusal);
          expect(
            (yield* SubscriptionRef.get(follower.forgetting)).map(
              (binding) => binding.environmentId,
            ),
          ).toEqual([envA]);
          refusing = false;
          expect(yield* follower.forgetRetired({ instanceId: A, environmentId: envA })).toBe(
            "forgotten",
          );
          expect(current()).toEqual({ machines: [], retired: [] });
          expect(cleaned.has(envA)).toBe(true);
          expect(driver.calls).not.toContain("session a");
          expect(yield* SubscriptionRef.get(follower.forgetting)).toEqual([]);
        }),
    );
  });

  it.effect(
    "forgets nothing when the machine the user was shown no longer holds the environment",
    () => {
      const envC = EnvironmentId.make("environment-c");
      const cleaned = new Set<EnvironmentId>();
      return run(
        fake({ session: () => new Promise(() => undefined), cleaned }),
        {
          // A moved to envC (its envA retired); B holds envB.
          machines: [
            { instanceId: A, environmentId: envC, label: "Studio", enabled: true },
            { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          ],
          retired: [{ instanceId: A, environmentId: envA, label: "Studio" }],
        },
        ({ follower, driver, stored: current }) =>
          Effect.gen(function* () {
            const before = current();
            // Shown A's row with envB: another machine holds that environment now.
            expect(yield* follower.forget(envB, A)).toBe("takenOver");
            // Shown A's row with envA: A moved to envC meanwhile.
            expect(yield* follower.forget(envA, A)).toBe("moved");
            // Shown a machine no longer stored with envA: A's earlier binding there is not its own.
            expect(yield* follower.forget(envA, "d".repeat(64))).toBe("changed");
            expect(current()).toEqual(before);
            expect(cleaned.size).toBe(0);
            expect(driver.calls.filter((call) => call.startsWith("forget"))).toEqual([]);
          }),
      );
    },
  );

  it.effect(
    "finishes a listed removal this launch could not register, when Forget is asked",
    () => {
      let skipping = true;
      const cleaned = new Set<EnvironmentId>();
      return run(
        fake({
          session: () => new Promise(() => undefined),
          // The launch could not register it again, so its removal has not begun.
          skipsInstall: (environmentId) => skipping && environmentId === envB,
          cleaned,
        }),
        {
          machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: true }],
          retired: [],
          forgetting: [{ instanceId: B, environmentId: envB, label: "Laptop" }],
        },
        ({ follower, stored: current }) =>
          Effect.gen(function* () {
            yield* follower.retry(envA);
            expect(current().forgetting).toHaveLength(1);
            skipping = false;
            yield* follower.forget(envB);
            expect(cleaned.has(envB)).toBe(true);
            expect(current().forgetting).toBeUndefined();
          }),
      );
    },
  );

  it.effect(
    "registers a retired environment the launch could not install before forgetting it, data and all",
    () => {
      let skipping = true;
      const cleaned = new Set<EnvironmentId>();
      return run(
        fake({
          session: () => new Promise(() => undefined),
          skipsInstall: (environmentId) => skipping && environmentId === envB,
          cleaned,
        }),
        {
          machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: true }],
          retired: [{ instanceId: B, environmentId: envB, label: "Laptop" }],
        },
        ({ follower, stored: current }) =>
          Effect.gen(function* () {
            yield* follower.retry(envA);
            // Still not registered: Forget says so, and the binding stays listed for a later try.
            const failed = yield* follower
              .forgetRetired({ instanceId: B, environmentId: envB })
              .pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "PlatformEnvironmentRemovalError" });
            expect(current().forgetting).toEqual([
              { instanceId: B, environmentId: envB, label: "Laptop" },
            ]);
            expect(cleaned.has(envB)).toBe(false);
            // Settings shows it as a removal still under way.
            expect(
              (yield* SubscriptionRef.get(follower.forgetting)).map(
                (binding) => binding.environmentId,
              ),
            ).toEqual([envB]);
            // Registered now: the removal runs its cleanup before the record lets it go.
            skipping = false;
            expect(yield* follower.forgetRetired({ instanceId: B, environmentId: envB })).toBe(
              "forgotten",
            );
            expect(cleaned.has(envB)).toBe(true);
            expect(current().forgetting).toBeUndefined();
            expect(yield* SubscriptionRef.get(follower.forgetting)).toEqual([]);
          }),
      );
    },
  );

  it.live("reports Forget done only once the stored record no longer lists the removal", () => {
    let saves = 0;
    return run(
      fake({
        session: () => new Promise(() => undefined),
        // The save that drops the finished removal from the record fails once (after the
        // Forget's intent and the removal's own).
        beforeSave: () => {
          saves += 1;
          return saves === 3 ? Promise.reject(new Error("busy")) : Promise.resolve();
        },
      }),
      stored(),
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          yield* follower.forget(envA);
          expect(current()).toEqual({ machines: [], retired: [] });
        }),
      quickBackoff,
    );
  });

  /** Waits until the follower's paired machines with no registration match `wanted`. */
  const pendingWhen = (
    follower: Follower.MeshFollower,
    wanted: (all: ReadonlyMap<string, Follower.PendingMachine>) => boolean,
  ) =>
    SubscriptionRef.changes(follower.pending).pipe(
      Stream.filter(wanted),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );

  it.effect(
    "lists a machine that denied this device before it was learned, and asks it again",
    () => {
      let denying = true;
      return run(
        fake({
          ports: new Map([[B, 50_002]]),
          descriptor: () =>
            denying
              ? Promise.reject(nativeFailure("denied"))
              : Promise.resolve(descriptor(envB, "Laptop")),
        }),
        { machines: [], retired: [] },
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([{ instanceId: B, name: "laptop" }]);
            const listed = yield* pendingWhen(follower, (all) => all.has(B));
            expect(listed.get(B)).toEqual({ instanceId: B, name: "laptop", reason: "denied" });
            denying = false;
            yield* follower.retryMachine(B);
            yield* until(changes, `resume ${envB}`);
            yield* pendingWhen(follower, (all) => !all.has(B));
          }),
      );
    },
  );

  it.effect(
    "lists a machine on a Noli older than 0.2 as such, stops asking it, and asks on Retry",
    () => {
      let older = true;
      let reads = 0;
      return run(
        fake({
          ports: new Map([[B, 50_002]]),
          descriptor: async () => {
            reads += 1;
            return older ? { status: 404, body: "" } : descriptor(envB, "Laptop");
          },
        }),
        { machines: [], retired: [] },
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([{ instanceId: B, name: "laptop" }]);
            // A 404 counts once a second read, a backoff later, answers the same.
            while (reads < 2) yield* TestClock.adjust("1 second");
            const listed = yield* pendingWhen(follower, (all) => all.has(B));
            expect(listed.get(B)).toEqual({ instanceId: B, name: "laptop", reason: "older" });
            // Settled: no timer asks again, however long it waits.
            const asked = reads;
            yield* TestClock.adjust("10 minutes");
            expect(reads).toBe(asked);
            // Updated, then Retry: learned and followed.
            older = false;
            yield* follower.retryMachine(B);
            yield* until(changes, `resume ${envB}`);
            yield* pendingWhen(follower, (all) => !all.has(B));
          }),
      );
    },
  );

  it.effect("asks again before listing a machine whose descriptor answered 404 once", () => {
    let reads = 0;
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => {
          reads += 1;
          // A route not mounted yet, say: the next read finds it.
          return reads === 1 ? { status: 404, body: "" } : descriptor(envB, "Laptop");
        },
      }),
      { machines: [], retired: [] },
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          while (reads < 2) yield* TestClock.adjust("1 second");
          yield* until(changes, `resume ${envB}`);
          expect((yield* pendingWhen(follower, () => true)).get(B)).toBeUndefined();
        }),
    );
  });

  it.effect("lists a machine that refused this phone, then answered 404, as older", () => {
    let denying = true;
    let reads = 0;
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => {
          reads += 1;
          if (denying) throw nativeFailure("denied");
          return { status: 404, body: "" };
        },
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.reason === "denied");
          denying = false;
          let asked = reads;
          yield* follower.retryMachine(B);
          while (reads < asked + 2) yield* TestClock.adjust("1 second");
          yield* pendingWhen(follower, (all) => all.get(B)?.reason === "older");
          // Older is no verdict that stands: the next foreground asks again.
          asked = reads;
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [{ instanceId: B, port: 50_002 }],
          });
          while (reads === asked) yield* TestClock.adjust("1 second");
        }),
    );
  });

  it.effect("takes a 404 before a denial as no part of a later 404", () => {
    const answers: Array<"404" | "denied" | "ok"> = ["404", "denied", "404", "ok"];
    let reads = 0;
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => {
          const answer = answers[Math.min(reads, answers.length - 1)];
          reads += 1;
          if (answer === "denied") throw nativeFailure("denied");
          return answer === "404" ? { status: 404, body: "" } : descriptor(envB, "Laptop");
        },
      }),
      { machines: [], retired: [] },
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          while (reads < 2) yield* TestClock.adjust("1 second");
          yield* pendingWhen(follower, (all) => all.get(B)?.reason === "denied");
          // After Retry, one 404 is asked again, as a first one is: the machine is learned.
          yield* follower.retryMachine(B);
          while (reads < 4) yield* TestClock.adjust("1 second");
          yield* until(changes, `resume ${envB}`);
        }),
    );
  });

  it.effect("asks a 404 again in a new foreground, whatever the last one heard", () => {
    const answers: Array<"404" | "ok"> = ["404", "404", "ok"];
    let reads = 0;
    let firstRead: () => void = () => undefined;
    const readOnce = new Promise<void>((resolve) => (firstRead = resolve));
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => {
          const answer = answers[Math.min(reads, answers.length - 1)];
          reads += 1;
          firstRead();
          return answer === "404" ? { status: 404, body: "" } : descriptor(envB, "Laptop");
        },
      }),
      { machines: [], retired: [] },
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* Effect.promise(() => readOnce);
          // Gone to the background before the second read: the next foreground starts afresh.
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [{ instanceId: B, port: 50_002 }],
          });
          while (reads < 3) yield* TestClock.adjust("1 second");
          yield* until(changes, `resume ${envB}`);
        }),
    );
  });

  it.effect("asks a 404 again once Mesh Core dropped and paired the machine again", () => {
    const answers: Array<"404" | "ok"> = ["404", "404", "ok"];
    let reads = 0;
    let firstRead: () => void = () => undefined;
    const readOnce = new Promise<void>((resolve) => (firstRead = resolve));
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => {
          const answer = answers[Math.min(reads, answers.length - 1)];
          reads += 1;
          firstRead();
          return answer === "404" ? { status: 404, body: "" } : descriptor(envB, "Laptop");
        },
      }),
      { machines: [], retired: [] },
      ({ driver, changes }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* Effect.promise(() => readOnce);
          // Dropped and paired again: it starts clean.
          driver.emitPaired([]);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          while (reads < 3) yield* TestClock.adjust("1 second");
          yield* until(changes, `resume ${envB}`);
        }),
    );
  });

  it.effect(
    "does not ask a machine on an older Noli again when another machine is forgotten",
    () => {
      let readsOfB = 0;
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
          ]),
          descriptor: async (instanceId) => {
            if (instanceId === A) return descriptor(envA, "Studio");
            readsOfB += 1;
            return { status: 404, body: "" };
          },
        }),
        stored(),
        ({ follower, driver, changes }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([
              { instanceId: A, name: "studio" },
              { instanceId: B, name: "laptop" },
            ]);
            while (readsOfB < 2) yield* TestClock.adjust("1 second");
            yield* pendingWhen(follower, (all) => all.get(B)?.reason === "older");
            const asked = readsOfB;
            // A Forget lets go of claims machines waited on; an older Noli waits on none.
            yield* follower.forget(envA);
            yield* TestClock.adjust("1 minute");
            expect(readsOfB).toBe(asked);
          }),
      );
    },
  );

  /** What a hand-over's registry cleared: a hand-over keeps the data, so nothing. */
  const handedCleaned = new Set<EnvironmentId>();

  it.effect("hands over a record whose Forget did not finish without that Forget", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // The launch cannot finish A's Forget: Mesh Core refuses it.
        forget: () => Promise.reject(nativeFailure("locked")),
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true, forgetting: true },
        ],
        retired: [],
      },
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* follower.handOver({ instanceId: B, holderInstanceId: A, environmentId: envA });
          // B keeps the record and its data, and is followed: A's Forget is not B's.
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: true },
          ]);
          do yield* until(changes, `resume ${envA}`);
          while (!driver.forwarding.has(B));
        }),
    ),
  );

  it.effect("hands an environment over to a machine paired again under a new identity", () =>
    run(
      fake({
        cleaned: handedCleaned,
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // B is A's machine paired again: it reports A's environment, and A's old key no longer
        // answers.
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          // Mesh Core pairs B, and no longer A.
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          const listed = yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          expect(listed.get(B)).toMatchObject({
            reason: "waiting",
            holder: { instanceId: A, environmentId: envA, label: "Studio" },
          });
          yield* follower.handOver({ instanceId: B, holderInstanceId: A, environmentId: envA });
          expect(handedCleaned.has(envA)).toBe(false);
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: true },
          ]);
          // Mesh Core no longer pairs A: nothing of it is forgotten there.
          expect(driver.calls).not.toContain("forget a");
          // Resumed on B's own registration, once B forwards.
          do yield* until(changes, `resume ${envA}`);
          while (!driver.forwarding.has(B));
          expect((yield* SubscriptionRef.get(follower.pending)).has(B)).toBe(false);
        }),
    ),
  );

  it.effect("hands over from an older record still paired but offline, forgetting its pin", () =>
    run(
      fake({
        cleaned: handedCleaned,
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A reinstalled machine's old pin stays paired, and never answers again.
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* follower.handOver({ instanceId: B, holderInstanceId: A, environmentId: envA });
          expect(handedCleaned.has(envA)).toBe(false);
          expect(driver.calls).toContain("forget a");
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: true },
          ]);
          do yield* until(changes, `resume ${envA}`);
          while (!driver.forwarding.has(B));
        }),
    ),
  );

  it.effect("stops every machine before Mesh is turned off, and follows them once it is on", () =>
    run(fake(), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        yield* follower.turnOff;
        expect(driver.calls.slice(-2)).toEqual(["forward a false", "disconnect"]);
        // A status meanwhile follows nothing, however long it is off.
        const off = driver.calls.length;
        driver.emitPaired([{ instanceId: A, name: "studio" }]);
        yield* TestClock.adjust("2 minutes");
        expect(driver.calls.slice(off).filter((call) => call.startsWith("session"))).toEqual([]);
        yield* follower.turnOn;
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("reads that Mesh is off from the node's first status, until it is turned on", () =>
    run(fake(), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // Turned off before this launch: the node keeps it, and its first status says so. The
        // machine stops as a switch-off would stop it.
        driver.emitPaired([{ instanceId: A, name: "studio" }], false);
        yield* until(changes, `suspend ${envA}`);
        expect(driver.forwarding.has(A)).toBe(false);
        const off = driver.calls.length;
        // A later snapshot decides nothing: one from before a command can come after it. Opening
        // the node (Settings does) leaves Mesh off too.
        driver.emitPaired([{ instanceId: A, name: "studio" }], true);
        yield* follower.start;
        yield* TestClock.adjust("2 minutes");
        expect(driver.calls.slice(off).filter((call) => call.startsWith("session"))).toEqual([]);
        yield* follower.turnOn;
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("follows the node's own word after a switch that took and still failed", () =>
    run(fake({ switchTakesThenFails: true }), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // Off took, though the call failed: every machine stays stopped, however long.
        yield* follower.turnOff.pipe(Effect.flip);
        const off = driver.calls.length;
        yield* TestClock.adjust("2 minutes");
        expect(driver.forwarding.has(A)).toBe(false);
        expect(driver.calls.slice(off).filter((call) => call.startsWith("session"))).toEqual([]);
        // On took, though the call failed: every machine is followed again.
        yield* follower.turnOn.pipe(Effect.flip);
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("takes a failed switch as not made when the node cannot say", () =>
    run(
      fake({ enableFails: true, disconnectFails: true, enabledUnreadable: true }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // Off failed: still on, and followed again.
          yield* follower.turnOff.pipe(Effect.flip);
          yield* until(changes, `resume ${envA}`);
          // On failed: nothing changes, and A still forwards.
          yield* follower.turnOn.pipe(Effect.flip);
          expect(driver.forwarding.has(A)).toBe(true);
        }),
    ),
  );

  it.effect("leaves Mesh off when turning it off again fails and the node cannot say", () =>
    run(
      fake({ disconnectFails: true, enabledUnreadable: true }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // Turned off before this launch, as its first status says.
          driver.emitPaired([{ instanceId: A, name: "studio" }], false);
          yield* until(changes, `suspend ${envA}`);
          const off = driver.calls.length;
          yield* follower.turnOff.pipe(Effect.flip);
          yield* TestClock.adjust("2 minutes");
          expect(driver.calls.slice(off).filter((call) => call.startsWith("session"))).toEqual([]);
        }),
    ),
  );

  it.effect("keeps Mesh off when turning it on failed and the node says it is off", () =>
    run(fake({ enableFails: true, nodeOff: true }), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        yield* follower.turnOn.pipe(Effect.flip);
        yield* until(changes, `suspend ${envA}`);
        expect(driver.forwarding.has(A)).toBe(false);
      }),
    ),
  );

  it.effect("forgets every binding once the phone's identity is reset", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({ cleaned }),
      {
        machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: true }],
        retired: [{ instanceId: A, environmentId: envB, label: "Studio" }],
      },
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.resetIdentity([
            { instanceId: A, environmentId: envA },
            { instanceId: A, environmentId: envB },
          ]);
          expect(driver.calls).toContain("reset");
          expect(current()).toEqual({ machines: [], retired: [] });
          expect([...cleaned].sort()).toEqual([envA, envB].sort());
          expect(driver.forwarding.has(A)).toBe(false);
        }),
    );
  });

  it.effect(
    "forgets a mixed batch whole: one binding registered, one the launch could not install",
    () => {
      let skipping = true;
      const cleaned = new Set<EnvironmentId>();
      return run(
        fake({ cleaned, skipsInstall: (environmentId) => skipping && environmentId === envB }),
        {
          machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: true }],
          retired: [{ instanceId: A, environmentId: envB, label: "Studio" }],
        },
        ({ follower, changes, installs, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            skipping = false;
            yield* follower.resetIdentity([
              { instanceId: A, environmentId: envA },
              { instanceId: A, environmentId: envB },
            ]);
            // Neither is removed before it is marked, so both leave the record, data and all.
            expect(current()).toEqual({ machines: [], retired: [] });
            expect([...cleaned].sort()).toEqual([envA, envB].sort());
            // The machine stays registered as itself until it goes, so its own credential goes.
            const held = [...(yield* Queue.takeAll(installs))].map((each) => each.get(envA));
            expect(
              held.filter((entry) => entry?.connectionId.startsWith("mesh-retired:") === true),
            ).toEqual([]);
          }),
      );
    },
  );

  it.effect("keeps every machine when the identity reset fails, and follows them again", () =>
    run(fake({ resetFails: "key_locked" }), stored(), ({ follower, changes, stored: current }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const failed = yield* follower
          .resetIdentity([{ instanceId: A, environmentId: envA }])
          .pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "key_locked" });
        expect(current().machines).toEqual(stored().machines);
        // The identity shows it did not commit: its intent goes at once.
        expect(current().resetting).toBeUndefined();
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("forgets every binding before a state reset is acknowledged", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(fake({ cleaned }), stored(), ({ follower, driver, changes, stored: current }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // The reset dropped every pairing: status says so, and A no longer connects.
        driver.emitPaired([]);
        yield* until(changes, `suspend ${envA}`);
        yield* follower.acknowledgeStateReset([{ instanceId: A, environmentId: envA }]);
        expect(current()).toEqual({ machines: [], retired: [] });
        expect(cleaned.has(envA)).toBe(true);
        expect(driver.calls.at(-1)).toBe("acknowledge");
      }),
    );
  });

  it.effect("acknowledges a state reset only once a pairing confirm in flight has finished", () => {
    let release: () => void = () => undefined;
    const confirmed = new Promise<void>((resolve) => (release = resolve));
    let sent: () => void = () => undefined;
    const confirmSent = new Promise<void>((resolve) => (sent = resolve));
    return run(
      fake({
        pairConfirm: () => {
          sent();
          return confirmed;
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          const confirming = yield* follower.confirmPairing("request-1").pipe(Effect.forkChild);
          yield* Effect.promise(() => confirmSent);
          const acknowledging = yield* follower
            .acknowledgeStateReset([{ instanceId: A, environmentId: envA }])
            .pipe(Effect.forkChild);
          for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
          // Nothing deleted while the confirm is out: the pairing it makes keeps its binding.
          expect(current().machines).toHaveLength(1);
          expect(driver.calls).not.toContain("acknowledge");
          release();
          yield* Fiber.join(confirming);
          yield* Fiber.join(acknowledging);
          expect(current()).toEqual({ machines: [], retired: [] });
        }),
    );
  });

  it.effect("acknowledges a state reset only once a confirmed pairing is stored", () => {
    let store: () => void = () => undefined;
    const stored_ = new Promise<string | null>((resolve) => (store = () => resolve(null)));
    return run(
      // The confirm returns at once; Mesh Core stores the pairing when the server acknowledges.
      fake({ pairingSettled: () => stored_ }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          const confirming = yield* follower.confirmPairing("request-1").pipe(Effect.forkChild);
          for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
          expect(driver.calls).toContain("confirm request-1");
          const acknowledging = yield* follower
            .acknowledgeStateReset([{ instanceId: A, environmentId: envA }])
            .pipe(Effect.forkChild);
          for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
          // The user's confirm has answered, but the pairing is not stored yet: nothing is
          // deleted until it is.
          yield* Fiber.join(confirming);
          expect(current().machines).toHaveLength(1);
          expect(driver.calls).not.toContain("acknowledge");
          store();
          yield* Fiber.join(acknowledging);
          expect(current()).toEqual({ machines: [], retired: [] });
        }),
    );
  });

  it.effect(
    "runs a Forget while an acknowledgement waits for a confirmed pairing to settle",
    () => {
      let store: () => void = () => undefined;
      const stored_ = new Promise<string | null>((resolve) => (store = () => resolve(null)));
      return run(
        fake({ pairingSettled: () => stored_ }),
        stored(),
        ({ follower, changes, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            const confirming = yield* follower.confirmPairing("request-1").pipe(Effect.forkChild);
            for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
            const acknowledging = yield* follower
              .acknowledgeStateReset([{ instanceId: A, environmentId: envA }])
              .pipe(Effect.forkChild);
            for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
            // The acknowledgement waits on the pairing, not on the command lock: a Forget goes on.
            expect(yield* follower.forget(envA)).toBe("forgotten");
            expect(current().machines).toHaveLength(0);
            yield* Fiber.join(confirming);
            store();
            yield* Fiber.join(acknowledging);
          }),
      );
    },
  );

  it.effect(
    "fails a confirm Mesh Core refused at once, and lets the acknowledgement go ahead",
    () =>
      run(
        fake({
          pairConfirm: () => Promise.reject(nativeFailure("state")),
          // Never settles: a refused confirm must not wait for it.
          pairingSettled: () => new Promise(() => undefined),
        }),
        stored(),
        ({ follower, changes, stored: current }) =>
          Effect.gen(function* () {
            yield* until(changes, `resume ${envA}`);
            const failed = yield* follower.confirmPairing("request-1").pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "state" });
            yield* follower.acknowledgeStateReset([{ instanceId: A, environmentId: envA }]);
            expect(current()).toEqual({ machines: [], retired: [] });
          }),
      ),
  );

  it.effect("starts no pairing confirm while a state-reset acknowledgement deletes", () => {
    const save = heldSave();
    return run(fake({ beforeSave: save.beforeSave }), stored(), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const acknowledging = yield* follower
          .acknowledgeStateReset([{ instanceId: A, environmentId: envA }])
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => save.started);
        const confirming = yield* follower.confirmPairing("request-2").pipe(Effect.forkChild);
        for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
        expect(driver.calls).not.toContain("confirm request-2");
        save.release();
        yield* Fiber.join(acknowledging);
        yield* Fiber.join(confirming);
        expect(driver.calls.indexOf("confirm request-2")).toBeGreaterThan(
          driver.calls.indexOf("acknowledge"),
        );
      }),
    );
  });

  it.effect("says a retired environment was taken back, rather than forgotten", () => {
    const save = heldSave();
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Studio"),
        session: () => new Promise(() => undefined),
        // B's takeover is being saved when Forget of the retired binding is asked.
        beforeSave: save.beforeSave,
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* Effect.promise(() => save.started);
          const forgetting = yield* follower.forget(envA).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          save.release();
          expect(yield* Fiber.join(forgetting)).toBe("takenOver");
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: true },
          ]);
        }),
    );
  });

  it.effect("opens the node again when it closed after it started", () => {
    let starts = 0;
    let closed = false;
    return run(
      fake({
        start: async () => {
          starts += 1;
          closed = false;
          return { forwardedDial: true };
        },
        session: () =>
          closed ? Promise.reject(nativeFailure("not_started")) : Promise.resolve(guardedGrant),
      }),
      stored(),
      ({ changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // The node closes; the next refresh finds it so.
          closed = true;
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `suspend ${envA}`);
          // Open for less than its stable time: reopened after the backoff's second step.
          yield* TestClock.adjust("2 seconds");
          yield* until(changes, `resume ${envA}`);
          expect(starts).toBe(2);
        }),
    );
  });

  it.effect("opens the node for Forget when it has not opened yet", () => {
    let starts = 0;
    let failed: () => void = () => undefined;
    const firstFailed = new Promise<void>((resolve) => (failed = resolve));
    return run(
      fake({
        // The foreground's start fails; Forget's opens it.
        start: async () => {
          starts += 1;
          if (starts === 1) {
            failed();
            throw nativeFailure("key_locked");
          }
          return { forwardedDial: true };
        },
        forget: async () => {
          if (starts < 2) throw nativeFailure("not_started");
        },
        session: () => new Promise(() => undefined),
      }),
      stored(),
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => firstFailed);
          yield* Effect.yieldNow;
          yield* follower.forget(envA);
          expect(starts).toBe(2);
          expect(current().machines).toEqual([]);
        }),
    );
  });

  it.effect("forgets a paired machine that has no registration, by its instance", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: () => Promise.reject(nativeFailure("denied")),
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* pendingWhen(follower, (all) => all.has(B));
          expect(yield* follower.forgetPaired(B)).toBe("forgotten");
          expect(driver.calls).toContain("forget b");
          expect((yield* SubscriptionRef.get(follower.pending)).has(B)).toBe(false);
        }),
    ),
  );

  it.effect("acknowledges a retired environment a machine took back without forgetting it", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: async () => descriptor(envA, "Studio"),
      }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* until(changes, `resume ${envA}`);
          expect(yield* follower.forgetRetired({ instanceId: A, environmentId: envA })).toBe(
            "takenOver",
          );
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envA, label: "Studio", enabled: true },
          ]);
          expect(driver.calls).not.toContain("forget b");
        }),
    ),
  );

  it.effect("forgets nothing of a machine learned while its Forget was being confirmed", () =>
    run(
      fake({ ports: new Map([[B, 50_002]]), descriptor: async () => descriptor(envB, "Laptop") }),
      { machines: [], retired: [] },
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* until(changes, `resume ${envB}`);
          expect(yield* follower.forgetPaired(B)).toBe("nowRegistered");
          expect(current().machines).toHaveLength(1);
          expect(driver.calls).not.toContain("forget b");
        }),
    ),
  );

  it.effect("hands nothing over for a claim that is not the one confirmed", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async () => descriptor(envA, "Studio"),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: C, environmentId: envC })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "not_waiting" });
          expect(current().machines).toEqual(stored().machines);
        }),
    ),
  );

  it.effect("hands nothing over while the older record's machine answers a descriptor read", () => {
    let waitsOfA = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A has not answered this foreground, but answers when asked.
        // A's loop finds it unreachable at first; the hand-over's own wait finds its node up.
        waitReady: (instanceId) =>
          instanceId === A && (waitsOfA += 1) === 1
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        descriptor: async () => descriptor(envA, "Studio"),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          // A is still paired: its old pin, or a live machine.
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
          expect(driver.calls).not.toContain("forget a");
        }),
    );
  });

  it.effect("keeps a machine paired since the state reset when it is acknowledged", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [C, 50_003],
        ]),
        descriptor: async (instanceId) =>
          instanceId === C ? descriptor(envC, "Laptop") : descriptor(envA, "Studio"),
        // Only C is paired under the new identity.
        pairedNow: [C],
        cleaned,
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* untilAll(changes, [`resume ${envA}`, `resume ${envC}`]);
          expect(yield* follower.stateResetTargets).toEqual([
            { instanceId: A, environmentId: envA },
          ]);
          yield* follower.acknowledgeStateReset([{ instanceId: A, environmentId: envA }]);
          expect(current().machines).toEqual([
            { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
          ]);
          expect(cleaned.has(envC)).toBe(false);
        }),
    );
  });

  it.effect("deletes nothing beyond what the user was told a reset deletes", () =>
    run(fake(), stored(), ({ follower, driver, changes, stored: current }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const failed = yield* follower.resetIdentity([]).pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "MeshTargetsChangedError" });
        expect(driver.calls).not.toContain("reset");
        expect(current().machines).toEqual(stored().machines);
      }),
    ),
  );

  it.effect("forgets every binding when the identity reset commits but does not finish", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({ resetFails: "reset_incomplete", cleaned }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          expect(yield* follower.resetIdentity([{ instanceId: A, environmentId: envA }])).toBe(
            "incomplete",
          );
          expect(current()).toEqual({ machines: [], retired: [] });
          expect(cleaned.has(envA)).toBe(true);
        }),
    );
  });

  it.effect("keeps an earlier unfinished removal listed through an identity reset", () =>
    run(
      fake({
        session: () => new Promise(() => undefined),
        // The launch could not register it again, so its removal has not begun.
        skipsInstall: (environmentId) => environmentId === envB,
      }),
      {
        machines: [{ instanceId: A, environmentId: envA, label: "Studio", enabled: true }],
        retired: [],
        forgetting: [{ instanceId: B, environmentId: envB, label: "Laptop" }],
      },
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          yield* follower.resetIdentity(yield* follower.resetTargets);
          expect(current()).toEqual({
            machines: [],
            retired: [],
            forgetting: [{ instanceId: B, environmentId: envB, label: "Laptop" }],
          });
        }),
    ),
  );

  it.effect("keeps a machine learned while the identity reset runs", () => {
    let started: () => void = () => undefined;
    let finish: () => void = () => undefined;
    const resetStarted = new Promise<void>((resolve) => (started = resolve));
    const resetHeld = new Promise<void>((resolve) => (finish = resolve));
    let learnB: () => void = () => undefined;
    const descriptorB = new Promise<void>((resolve) => (learnB = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: async (instanceId) => {
          if (instanceId !== B) return descriptor(envA, "Studio");
          await descriptorB;
          return descriptor(envB, "Laptop");
        },
        session: (instanceId) =>
          instanceId === A ? Promise.resolve(guardedGrant) : new Promise(() => undefined),
        duringReset: () => {
          started();
          return resetHeld;
        },
      }),
      stored(),
      ({ follower, driver, changes, saves, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "laptop" },
          ]);
          // The user was told of A's environment only.
          const resetting = yield* follower
            .resetIdentity([{ instanceId: A, environmentId: envA }])
            .pipe(Effect.forkChild);
          yield* Effect.promise(() => resetStarted);
          // B is learned while the reset runs.
          learnB();
          let latest = yield* Queue.take(saves);
          while (!latest.machines.some((machine) => machine.instanceId === B))
            latest = yield* Queue.take(saves);
          finish();
          yield* Fiber.join(resetting);
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          ]);
        }),
    );
  });

  it.effect("hands nothing over from an older record whose machine is connected", () => {
    let readsOfA = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // B reports A's environment; A forwards, then stops answering descriptor reads.
        descriptor: (instanceId) => {
          if (instanceId === B) return Promise.resolve(descriptor(envA, "Studio"));
          // Its first turn reads it twice (before the session, and for the first token).
          readsOfA += 1;
          return readsOfA <= 2
            ? Promise.resolve(descriptor(envA, "Studio"))
            : Promise.reject(nativeFailure("unavailable"));
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          // A's next refresh answers after B's claim: two machines answering at once.
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `resume ${envA}`);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("hands nothing over when the probe of the older machine decides nothing", () => {
    let waitsOfA = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A's loop finds it unreachable at first; the hand-over's own wait finds its node up.
        waitReady: (instanceId) =>
          instanceId === A && (waitsOfA += 1) === 1
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        // A's probe is cut short (the node busy); B reports A's environment.
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("busy"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          // A is still paired: its old pin, or a live machine.
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "busy" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("counts a denial from the older machine as an answer", () => {
    let waitsOfA = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A's loop finds it unreachable at first; the hand-over's own wait finds its node up.
        waitReady: (instanceId) =>
          instanceId === A && (waitsOfA += 1) === 1
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("denied"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          // A is still paired: its old pin, or a live machine.
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("hands nothing over to a waiting machine that reports another environment now", () => {
    let bReads = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        // B was recreated meanwhile: its descriptor now reports another environment.
        descriptor: (instanceId) => {
          if (instanceId === A) return Promise.reject(nativeFailure("unavailable"));
          bReads += 1;
          return Promise.resolve(descriptor(bReads === 1 ? envA : envC, "Studio"));
        },
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "not_waiting" });
          expect(current().machines).toEqual(stored().machines);
          expect(driver.calls).not.toContain("forget a");
        }),
    );
  });

  it.live("acknowledges a machine's earlier environment again after its removal failed", () => {
    let keep = true;
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({ session: () => new Promise(() => undefined), keepsRemoval: () => keep, cleaned }),
      { machines: [], retired: [{ instanceId: A, environmentId: envA, label: "Studio" }] },
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower
            .forgetRetired({ instanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "PlatformEnvironmentRemovalError" });
          keep = false;
          expect(yield* follower.forgetRetired({ instanceId: A, environmentId: envA })).toBe(
            "forgotten",
          );
          expect(cleaned.has(envA)).toBe(true);
          expect(current()).toEqual({ machines: [], retired: [] });
        }),
      quickBackoff,
    );
  });

  it.effect("waits for the older machine's path before it decides that machine is gone", () => {
    let waitsOfA = 0;
    let pathUp = false;
    let up: () => void = () => undefined;
    const path = new Promise<void>((resolve) => (up = resolve));
    let waiting: () => void = () => undefined;
    const probeWaits = new Promise<void>((resolve) => (waiting = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // Just back in the foreground: A's path is not up yet, and comes up during the wait.
        waitReady: (instanceId) => {
          if (instanceId !== A) return Promise.resolve();
          waitsOfA += 1;
          if (waitsOfA === 1) return Promise.reject(nativeFailure("unavailable"));
          waiting();
          return path;
        },
        descriptor: (instanceId) =>
          instanceId === A && !pathUp
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const handing = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip, Effect.forkChild);
          // The path comes up while the hand-over's own wait is out.
          yield* Effect.promise(() => probeWaits);
          pathUp = true;
          up();
          expect(yield* Fiber.join(handing)).toMatchObject({
            _tag: "MeshHandOverError",
            reason: "holder_online",
          });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("deletes nothing when a state reset would delete more than the user was told", () =>
    run(fake({ pairedNow: [] }), stored(), ({ follower, driver, changes, stored: current }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const failed = yield* follower.acknowledgeStateReset([]).pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "MeshTargetsChangedError" });
        expect(driver.calls).not.toContain("acknowledge");
        expect(current().machines).toEqual(stored().machines);
      }),
    ),
  );

  it.effect("hands nothing over from a machine that answered after the claim was made", () => {
    let readsOfA = 0;
    let sessionsOfA = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A works, then its refresh brings a new token and A stops answering.
        waitReady: (instanceId) =>
          instanceId === A && readsOfA >= 2
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        descriptor: (instanceId) => {
          if (instanceId === B) return Promise.resolve(descriptor(envA, "Studio"));
          readsOfA += 1;
          return readsOfA <= 2
            ? Promise.resolve(descriptor(envA, "Studio"))
            : Promise.reject(nativeFailure("unavailable"));
        },
        session: (instanceId) => {
          if (instanceId !== A) return new Promise(() => undefined);
          sessionsOfA += 1;
          return Promise.resolve(
            sessionsOfA === 1
              ? guardedGrant
              : { ...guardedGrant, body: guardedGrant.body.replace("fresh", "rotated") },
          );
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `suspend ${envA}`);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("hands nothing over once the app left the foreground during the command", () => {
    let fail: () => void = () => undefined;
    let waitsOfA = 0;
    let probing: () => void = () => undefined;
    const probeAsked = new Promise<void>((resolve) => (probing = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) => {
          if (instanceId !== A) return Promise.resolve();
          waitsOfA += 1;
          if (waitsOfA === 1) return Promise.reject(nativeFailure("unavailable"));
          probing();
          return new Promise<void>(
            (_, reject) => (fail = () => reject(nativeFailure("unavailable"))),
          );
        },
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const handing = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip, Effect.forkChild);
          yield* Effect.promise(() => probeAsked);
          // Away and back while the probe waits.
          driver.emitLifecycle({ phase: "background", epoch: "3", listeners: [] });
          driver.emitLifecycle({
            phase: "foreground",
            epoch: "4",
            listeners: [
              { instanceId: A, port: 50_001 },
              { instanceId: B, port: 50_002 },
            ],
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          fail();
          expect(yield* Fiber.join(handing)).toMatchObject({
            _tag: "MeshNativeCallError",
            code: "background",
          });
          expect(current().machines).toEqual(stored().machines);
          expect(driver.calls).not.toContain("forget a");
        }),
    );
  });

  it.effect(
    "hands nothing over when the older machine's node answers but its read gets nowhere",
    () => {
      let waitsOfA = 0;
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
          ]),
          waitReady: (instanceId) =>
            instanceId === A && (waitsOfA += 1) === 1
              ? Promise.reject(nativeFailure("unavailable"))
              : Promise.resolve(),
          // Its node is up, but the read hits the dial's bound: nothing is decided.
          descriptor: (instanceId) =>
            instanceId === A
              ? Promise.reject(nativeFailure("unavailable"))
              : Promise.resolve(descriptor(envA, "Studio")),
        }),
        stored(),
        ({ follower, driver, stored: current }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([
              { instanceId: A, name: "studio" },
              { instanceId: B, name: "studio" },
            ]);
            yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
            const failed = yield* follower
              .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
              .pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "unavailable" });
            expect(current().machines).toEqual(stored().machines);
            expect(driver.calls).not.toContain("forget a");
          }),
      );
    },
  );

  it.effect(
    "keeps a machine's answer even when the environment it reports is held by another",
    () => {
      let readsOfA = 0;
      let answeredAgain: () => void = () => undefined;
      const secondRead = new Promise<void>((resolve) => (answeredAgain = resolve));
      return run(
        fake({
          ports: new Map([
            [A, 50_001],
            [B, 50_002],
            [C, 50_003],
          ]),
          // A answers twice, reporting C's environment (so it is claimed), then is unreachable.
          waitReady: (instanceId) =>
            instanceId === A && readsOfA >= 2
              ? Promise.reject(nativeFailure("unavailable"))
              : Promise.resolve(),
          descriptor: (instanceId) => {
            if (instanceId === B) return Promise.resolve(descriptor(envA, "Studio"));
            if (instanceId === C) return Promise.resolve(descriptor(envC, "Laptop"));
            readsOfA += 1;
            if (readsOfA === 2) answeredAgain();
            return readsOfA <= 2
              ? Promise.resolve(descriptor(envC, "Studio"))
              : Promise.reject(nativeFailure("unavailable"));
          },
          session: () => new Promise(() => undefined),
        }),
        {
          machines: [
            { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
            { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
          ],
          retired: [],
        },
        ({ follower, driver, stored: current }) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => driver.pairedReady);
            driver.emitPaired([
              { instanceId: A, name: "studio" },
              { instanceId: B, name: "studio" },
              { instanceId: C, name: "laptop" },
            ]);
            yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
            // A answers again after B's claim, though what it reports is held by C.
            yield* follower.retryMachine(A);
            yield* Effect.promise(() => secondRead);
            const failed = yield* follower
              .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
              .pipe(Effect.flip);
            expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
            expect(
              current()
                .machines.map((machine) => machine.instanceId)
                .sort(),
            ).toEqual([A, C].sort());
          }),
      );
    },
  );

  it.effect("hands over from an older machine that answered only before its claim was made", () => {
    let reinstalled = false;
    return run(
      fake({
        cleaned: handedCleaned,
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A works, then is reinstalled under a new key: its old pin never answers again.
        waitReady: (instanceId) =>
          instanceId === A && reinstalled
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A && reinstalled
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
        session: (instanceId) =>
          instanceId === A && reinstalled
            ? Promise.reject(nativeFailure("unavailable"))
            : instanceId === A
              ? Promise.resolve(guardedGrant)
              : new Promise(() => undefined),
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          reinstalled = true;
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* follower.handOver({ instanceId: B, holderInstanceId: A, environmentId: envA });
          expect(handedCleaned.has(envA)).toBe(false);
          expect(current().machines.map((machine) => machine.instanceId)).toEqual([B]);
        }),
    );
  });

  it.effect("moves other machines waiting on the environment to its new holder", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
          [C, 50_003],
        ]),
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
        session: () => new Promise(() => undefined),
      }),
      stored(),
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: B, name: "studio" },
            { instanceId: C, name: "studio" },
          ]);
          yield* pendingWhen(
            follower,
            (all) => all.get(B)?.holder !== undefined && all.get(C)?.holder !== undefined,
          );
          yield* follower.handOver({ instanceId: B, holderInstanceId: A, environmentId: envA });
          yield* pendingWhen(follower, (all) => all.get(C)?.holder?.instanceId === B);
        }),
    ),
  );

  it.effect("keeps a machine whose pairing came back while a state reset was acknowledged", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({
        // Unpaired when the reset was counted, paired again by the time the machines are stopped.
        pairedSequence: [[], [A]],
        cleaned,
      }),
      stored(),
      ({ follower, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* follower.acknowledgeStateReset([{ instanceId: A, environmentId: envA }]);
          expect(current().machines).toEqual(stored().machines);
          expect(cleaned.has(envA)).toBe(false);
        }),
    );
  });

  it.effect("counts a denial the transport reports as the older machine answering", () => {
    let gone = false;
    const unless = <T>(value: T) =>
      gone ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(value);
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) => (instanceId === A ? unless(undefined) : Promise.resolve()),
        descriptor: (instanceId) =>
          instanceId === A
            ? unless(descriptor(envA, "Studio"))
            : Promise.resolve(descriptor(envA, "Studio")),
        session: (instanceId) =>
          instanceId === A ? unless(guardedGrant) : new Promise(() => undefined),
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          // A denies a forwarded connection after B's claim, then cannot be reached.
          gone = true;
          driver.emitMachine({ instanceId: A, port: 50_001, reason: "denied" });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("dates a claim from when its descriptor came back, not from when it was saved", () => {
    let gone = false;
    const save = heldSave();
    const unless = <T>(value: T) =>
      gone ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(value);
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) => (instanceId === A ? unless(undefined) : Promise.resolve()),
        descriptor: (instanceId) =>
          instanceId === A
            ? unless(descriptor(envA, "Studio"))
            : Promise.resolve(descriptor(envA, "Studio")),
        session: (instanceId) =>
          instanceId === A ? unless(guardedGrant) : new Promise(() => undefined),
        // B's claim is being saved while A answers.
        beforeSave: save.beforeSave,
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* Effect.promise(() => save.started);
          // A's refresh answers while B's claim is held in its save.
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `resume ${envA}`);
          gone = true;
          save.release();
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("deletes nothing when the earlier environment shown is now another machine's", () => {
    const cleaned = new Set<EnvironmentId>();
    return run(
      fake({ session: () => new Promise(() => undefined), cleaned }),
      // B's earlier environment now; the user was shown A's.
      { machines: [], retired: [{ instanceId: B, environmentId: envA, label: "Laptop" }] },
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          expect(yield* follower.forgetRetired({ instanceId: A, environmentId: envA })).toBe(
            "changed",
          );
          expect(cleaned.has(envA)).toBe(false);
          expect(current().retired).toHaveLength(1);
        }),
    );
  });

  it.effect("offers no hand-over to a stored machine that reports another's environment", () => {
    let readA: () => void = () => undefined;
    const aRead = new Promise<void>((resolve) => (readA = resolve));
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [C, 50_003],
        ]),
        // A, stored under its own environment, now reports C's.
        descriptor: async (instanceId) => {
          if (instanceId === A) readA();
          return descriptor(envC, instanceId === A ? "Studio" : "Laptop");
        },
        session: () => new Promise(() => undefined),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: C, environmentId: envC, label: "Laptop", enabled: true },
        ],
        retired: [],
      },
      ({ follower, saves }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => aRead);
          // Its claim is checked in a save; once that has run, A is not listed as waiting.
          yield* Queue.take(saves);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect((yield* SubscriptionRef.get(follower.pending)).has(A)).toBe(false);
        }),
    );
  });

  it.effect("follows a machine waiting for an environment again once its holder moves away", () => {
    let aReports: EnvironmentId = envA;
    const envC = EnvironmentId.make("environment-c");
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        descriptor: (instanceId) =>
          Promise.resolve(
            instanceId === A ? descriptor(aReports, "Studio") : descriptor(envA, "Studio"),
          ),
        // A moved server hands out a new token, which has the descriptor read again.
        session: (instanceId) =>
          instanceId !== A
            ? new Promise(() => undefined)
            : Promise.resolve(
                aReports === envA
                  ? guardedGrant
                  : { ...guardedGrant, body: guardedGrant.body.replace("fresh", "moved") },
              ),
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder?.instanceId === A);
          // A now reports another environment: its old one is retired, and B takes it over.
          aReports = envC;
          yield* follower.retryMachine(A);
          yield* pendingWhen(follower, (all) => !all.has(B));
          expect(
            current()
              .machines.map((machine) => `${machine.instanceId}:${machine.environmentId}`)
              .sort(),
          ).toEqual([`${A}:${envC}`, `${B}:${envA}`].sort());
        }),
    );
  });

  it.effect("dates a claim for another environment anew", () => {
    let bReports: EnvironmentId = envA;
    let dGone = false;
    const dUnless = <T>(value: T) =>
      dGone ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(value);
    const envD = EnvironmentId.make("environment-d");
    const D = "d".repeat(64);
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
          [D, 50_004],
        ]),
        waitReady: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : instanceId === D
              ? dUnless(undefined)
              : Promise.resolve(),
        descriptor: (instanceId) => {
          if (instanceId === A) return Promise.reject(nativeFailure("unavailable"));
          if (instanceId === D) return dUnless(descriptor(envD, "Desk"));
          return Promise.resolve(descriptor(bReports, "Studio"));
        },
        session: (instanceId) =>
          instanceId === D ? dUnless(guardedGrant) : new Promise(() => undefined),
      }),
      {
        machines: [
          { instanceId: A, environmentId: envA, label: "Studio", enabled: true },
          { instanceId: D, environmentId: envD, label: "Desk", enabled: true },
        ],
        retired: [],
      },
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envD}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: B, name: "studio" },
            { instanceId: D, name: "desk" },
          ]);
          // B first waits for A's environment; D answers after that.
          yield* pendingWhen(follower, (all) => all.get(B)?.holder?.instanceId === A);
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `resume ${envD}`);
          // Then D is reinstalled, and B (D under its new key) reports D's environment.
          dGone = true;
          bReports = envD;
          yield* follower.retryMachine(B);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder?.instanceId === D);
          yield* follower.handOver({ instanceId: B, holderInstanceId: D, environmentId: envD });
          expect(
            current()
              .machines.map((machine) => machine.instanceId)
              .sort(),
          ).toEqual([A, B].sort());
        }),
    );
  });

  it.effect(
    "reports a reset that went through as done, though the bindings could not be saved",
    () => {
      let saves = 0;
      return run(
        fake({
          session: () => new Promise(() => undefined),
          // The reset's intent saves; every save after it fails.
          beforeSave: () =>
            ++saves === 1 ? Promise.resolve() : Promise.reject(new Error("locked")),
        }),
        stored(),
        ({ follower, driver, stored: current }) =>
          Effect.gen(function* () {
            expect(yield* follower.resetIdentity([{ instanceId: A, environmentId: envA }])).toBe(
              "leftover",
            );
            expect(driver.calls).toContain("reset");
            // Left for Forget, shown as no longer paired, and for the next launch to finish.
            expect(current().machines).toEqual(stored().machines);
            expect(current().resetting).toEqual({
              identity: "phone",
              bindings: [{ instanceId: A, environmentId: envA }],
            });
          }),
      );
    },
  );

  it.effect("resets nothing when the reset's intent cannot be saved", () =>
    run(
      fake({
        session: () => new Promise(() => undefined),
        beforeSave: () => Promise.reject(new Error("locked")),
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          const failed = yield* follower
            .resetIdentity([{ instanceId: A, environmentId: envA }])
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshMachineStoreError" });
          expect(driver.calls).not.toContain("reset");
          expect(current()).toEqual(stored());
        }),
    ),
  );

  it.effect("finishes at launch a reset that committed, and keeps what one that did not", () => {
    const cleaned = new Set<EnvironmentId>();
    const intent = { identity: "phone", bindings: [{ instanceId: A, environmentId: envA }] };
    return Effect.gen(function* () {
      // Committed: the node has another identity now.
      yield* run(
        fake({ cleaned, identity: "phone-reset" }),
        { ...stored(), resetting: intent },
        ({ saves }) =>
          Effect.gen(function* () {
            let saved = yield* Queue.take(saves);
            while (saved.resetting !== undefined) saved = yield* Queue.take(saves);
            // The intent goes in the save that lists the binding as being forgotten.
            expect(saved).toEqual({
              machines: [],
              retired: [],
              forgetting: [{ instanceId: A, environmentId: envA, label: "Studio" }],
            });
            while (saved.forgetting !== undefined) saved = yield* Queue.take(saves);
            expect(saved).toEqual({ machines: [], retired: [] });
            expect(cleaned.has(envA)).toBe(true);
          }),
      );
      // Not committed: the same identity, so the binding and its data stay.
      const kept = new Set<EnvironmentId>();
      yield* run(
        fake({ cleaned: kept, identity: "phone", session: () => new Promise(() => undefined) }),
        { ...stored(), resetting: intent },
        ({ saves }) =>
          Effect.gen(function* () {
            let saved = yield* Queue.take(saves);
            while (saved.resetting !== undefined) saved = yield* Queue.take(saves);
            expect(saved).toEqual(stored());
            expect(kept.size).toBe(0);
          }),
      );
    });
  });

  it.effect("keeps at launch a binding whose machine was paired again since the reset", () => {
    const cleaned = new Set<EnvironmentId>();
    const intent = { identity: "phone", bindings: [{ instanceId: A, environmentId: envA }] };
    return run(
      // Committed, and Mesh Core pairs A again: the user paired it after the reset.
      fake({
        cleaned,
        identity: "phone-reset",
        pairedNow: [A],
        session: () => new Promise(() => undefined),
      }),
      { ...stored(), resetting: intent },
      ({ saves }) =>
        Effect.gen(function* () {
          let saved = yield* Queue.take(saves);
          while (saved.resetting !== undefined) saved = yield* Queue.take(saves);
          expect(saved).toEqual(stored());
          expect(cleaned.size).toBe(0);
        }),
    );
  });

  it.effect("drops an older reset's intent when a reset has nothing to delete", () => {
    const intent = { identity: "phone", bindings: [{ instanceId: A, environmentId: envA }] };
    return run(
      // In the background nothing settles it, so only the reset can drop it.
      fake({
        session: () => new Promise(() => undefined),
        lifecycle: async () => ({ phase: "background", epoch: "1", listeners: [] }),
      }),
      { machines: [], retired: [], resetting: intent },
      ({ follower, stored: current }) =>
        Effect.gen(function* () {
          expect(yield* follower.resetIdentity([])).toBe("done");
          expect(current().resetting).toBeUndefined();
        }),
    );
  });

  it.effect("resets with nothing to delete though nothing can be saved", () =>
    run(
      fake({
        session: () => new Promise(() => undefined),
        beforeSave: () => Promise.reject(new Error("locked")),
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          expect(yield* follower.resetIdentity([])).toBe("done");
          expect(driver.calls).toContain("reset");
        }),
    ),
  );

  it.effect("keeps an answer that comes back after the turn that asked it was ended", () => {
    let sessionsOfA = 0;
    let readsOfB = 0;
    let aGone = false;
    let answerA: (value: ExchangeAnswer) => void = () => undefined;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) =>
          instanceId === A && aGone
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        session: (instanceId) => {
          if (instanceId !== A) return new Promise(() => undefined);
          sessionsOfA += 1;
          // A's refresh is still out when the hand-over ends its loop.
          if (sessionsOfA === 2) return new Promise((resolve) => (answerA = resolve));
          return Promise.resolve(guardedGrant);
        },
        descriptor: (instanceId) => {
          if (instanceId === A) {
            return aGone
              ? Promise.reject(nativeFailure("unavailable"))
              : Promise.resolve(descriptor(envA, "Studio"));
          }
          readsOfB += 1;
          // While the hand-over reads B, A's refresh answers; then A cannot be reached.
          if (readsOfB === 2) {
            answerA(guardedGrant);
            aGone = true;
          }
          return Promise.resolve(descriptor(envA, "Studio"));
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* TestClock.adjust("20 seconds");
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("blames the waiting machine when it is the one that cannot be reached", () => {
    let readsOfB = 0;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) => {
          if (instanceId === A) return Promise.reject(nativeFailure("unavailable"));
          readsOfB += 1;
          return readsOfB === 1
            ? Promise.resolve(descriptor(envA, "Studio"))
            : Promise.reject(nativeFailure("unavailable"));
        },
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({
            _tag: "MeshHandOverError",
            reason: "claimant_unreachable",
          });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("hands nothing over from an unpaired older machine that discovery found online", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
        // Mesh Core pairs only B; A, unpaired, was found online by the last discovery.
        onlineNow: [A, B],
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "studio" }]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    ),
  );

  it.effect("opens a node it finds closed when turning Mesh off, and turns it off", () => {
    let closed = false;
    return run(
      fake({
        disconnectClosed: () => closed,
        start: async () => {
          closed = false;
          return { forwardedDial: true };
        },
      }),
      stored(),
      ({ follower, driver, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          // The node closed underneath: the switch opens it again and turns it off, as turning on does.
          closed = true;
          yield* follower.turnOff;
          expect(driver.calls.filter((call) => call === "disconnect")).toHaveLength(2);
        }),
    );
  });

  it.effect("follows every machine again when Mesh could not be turned off", () =>
    run(fake({ disconnectFails: true }), stored(), ({ follower, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        const failed = yield* follower.turnOff.pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "MeshNativeCallError", code: "busy" });
        yield* until(changes, `resume ${envA}`);
      }),
    ),
  );

  it.effect("counts a response the older machine sent that could not be read as an answer", () => {
    let sessionsOfA = 0;
    let aGone = false;
    return run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        waitReady: (instanceId) =>
          instanceId === A && aGone
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A && aGone
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
        session: (instanceId) => {
          if (instanceId !== A) return new Promise(() => undefined);
          sessionsOfA += 1;
          // After B's claim, A answers its refresh with more than can be read, then is gone.
          if (sessionsOfA === 2) {
            aGone = true;
            return Promise.reject(nativeFailure("too_large"));
          }
          return Promise.resolve(guardedGrant);
        },
      }),
      stored(),
      ({ follower, driver, changes, stored: current }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          yield* TestClock.adjust("20 seconds");
          yield* until(changes, `suspend ${envA}`);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
        }),
    );
  });

  it.effect("hands nothing over from a paired older machine that discovery found online", () =>
    run(
      fake({
        ports: new Map([
          [A, 50_001],
          [B, 50_002],
        ]),
        // A is paired and on a slow path: its wait fails, but discovery found it online.
        waitReady: (instanceId) =>
          instanceId === A ? Promise.reject(nativeFailure("unavailable")) : Promise.resolve(),
        descriptor: (instanceId) =>
          instanceId === A
            ? Promise.reject(nativeFailure("unavailable"))
            : Promise.resolve(descriptor(envA, "Studio")),
        onlineNow: [A, B],
      }),
      stored(),
      ({ follower, driver, stored: current }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([
            { instanceId: A, name: "studio" },
            { instanceId: B, name: "studio" },
          ]);
          yield* pendingWhen(follower, (all) => all.get(B)?.holder !== undefined);
          const failed = yield* follower
            .handOver({ instanceId: B, holderInstanceId: A, environmentId: envA })
            .pipe(Effect.flip);
          expect(failed).toMatchObject({ _tag: "MeshHandOverError", reason: "holder_online" });
          expect(current().machines).toEqual(stored().machines);
          expect(driver.calls).not.toContain("forget a");
        }),
    ),
  );
});

describe("whether this phone has a paired machine", () => {
  it.effect("is false with nothing stored, and with only a retired environment", () =>
    Effect.gen(function* () {
      yield* run(fake({ ports: new Map() }), { machines: [], retired: [] }, ({ follower }) =>
        Effect.gen(function* () {
          expect(yield* follower.hasMachines).toBe(false);
        }),
      );
      yield* run(
        fake({ ports: new Map() }),
        {
          machines: [],
          retired: [{ instanceId: A, environmentId: envA, label: "Studio" }],
        },
        ({ follower }) =>
          Effect.gen(function* () {
            expect(yield* follower.hasMachines).toBe(false);
          }),
      );
    }),
  );

  it.effect("is true with a stored machine, switched off too", () =>
    Effect.gen(function* () {
      for (const enabled of [true, false]) {
        yield* run(fake(), stored(enabled), ({ follower }) =>
          Effect.gen(function* () {
            expect(yield* follower.hasMachines).toBe(true);
          }),
        );
      }
    }),
  );

  it.effect("is true with a paired machine whose descriptor has not answered yet", () => {
    let asked: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => (asked = resolve));
    return run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: () => {
          asked();
          return new Promise(() => undefined);
        },
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          expect(yield* follower.hasMachines).toBe(false);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* Effect.promise(() => reading);
          expect(yield* follower.hasMachines).toBe(true);
        }),
    );
  });

  it.effect("fails, never false, while the stored machines cannot be read", () =>
    run(fake({ unreadable: 100 }), stored(), ({ follower }) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(follower.hasMachines);
        expect(error._tag).toBe("MeshMachineStoreError");
      }),
    ),
  );

  it.effect("is true with a paired machine that denied this device", () =>
    run(
      fake({
        ports: new Map([[B, 50_002]]),
        descriptor: () => Promise.reject(nativeFailure("denied")),
      }),
      { machines: [], retired: [] },
      ({ follower, driver }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => driver.pairedReady);
          expect(yield* follower.hasMachines).toBe(false);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          yield* SubscriptionRef.changes(follower.pending).pipe(
            Stream.filter((all) => all.has(B)),
            Stream.runHead,
          );
          expect(yield* follower.hasMachines).toBe(true);
        }),
      quickBackoff,
    ),
  );
});
