import { describe, expect, it } from "@effect/vitest";
import {
  type BearerConnectionRegistration,
  EnvironmentRegistry,
  type PlatformConnectionRegistration,
} from "@noli/client-runtime/connection";
import { EnvironmentId } from "@noli/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as Follower from "./follower";
import type { ExchangeAnswer } from "./session";
import type { MeshMachineStore, MeshMachinesDocument } from "./store";

const A = "a".repeat(64);
const B = "b".repeat(64);
const envA = EnvironmentId.make("environment-a");
const envB = EnvironmentId.make("environment-b");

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
  session: (instanceId: string) => Promise<ExchangeAnswer>;
  descriptor: (instanceId: string) => Promise<ExchangeAnswer>;
  forget: (instanceId: string) => Promise<void>;
  setForwarding: (instanceId: string, forwarding: boolean) => Promise<unknown>;
  ports: Map<string, number>;
}

/** A native module the test drives, and every call the follower made, in order. */
function makeNative(fake: Fake, sessions: Queue.Queue<string>) {
  const calls: string[] = [];
  let lifecycle: ((event: Follower.MeshLifecycle) => void) | undefined;
  let machine: ((event: { instanceId: string; port: number; reason: string }) => void) | undefined;
  let paired: ((machines: ReadonlyArray<{ instanceId: string; name: string }>) => void) | undefined;
  let subscribed: () => void = () => undefined;
  /** Settles once the follower listens to status, so a test's announcement is not lost. */
  const pairedReady = new Promise<void>((resolve) => (subscribed = resolve));
  const native: Follower.MeshNative = {
    start: async () => ({ forwardedDial: fake.forwardedDial }),
    forget: async (instanceId) => {
      calls.push(`forget ${instanceId.slice(0, 1)}`);
      return fake.forget(instanceId);
    },
    onPairedMachines: (listener) => {
      paired = listener;
      subscribed();
      return () => (paired = undefined);
    },
    bind: async (instanceId) => ({ port: fake.ports.get(instanceId) ?? 0 }),
    setForwarding: async (instanceId, forwarding) => {
      calls.push(`forward ${instanceId.slice(0, 1)} ${forwarding}`);
      return fake.setForwarding(instanceId, forwarding);
    },
    lifecycle: async () => ({
      phase: "foreground",
      epoch: "2",
      listeners: [...fake.ports].map(([instanceId, port]) => ({ instanceId, port })),
    }),
    onLifecycle: (listener) => {
      lifecycle = listener;
      return () => (lifecycle = undefined);
    },
    onMachineChanged: (listener) => {
      machine = listener;
      return () => (machine = undefined);
    },
    waitReady: async () => undefined,
    session: (instanceId) => {
      calls.push(`session ${instanceId.slice(0, 1)}`);
      Queue.offerUnsafe(sessions, instanceId);
      return fake.session(instanceId);
    },
    descriptor: (instanceId) => fake.descriptor(instanceId),
  };
  return {
    native,
    calls,
    pairedReady,
    emitLifecycle: (event: Follower.MeshLifecycle) => lifecycle?.(event),
    emitMachine: (event: { instanceId: string; port: number; reason: string }) => machine?.(event),
    emitPaired: (machines: ReadonlyArray<{ instanceId: string; name: string }>) =>
      paired?.(machines),
  };
}

/** A registry that records what the follower applied, and each change it waits on. */
const makeRegistry = Effect.gen(function* () {
  const snapshots = yield* Queue.unbounded<ReadonlyArray<PlatformConnectionRegistration>>();
  const changes = yield* Queue.unbounded<string>();
  const registry = {
    reconcilePlatform: (registrations: ReadonlyArray<PlatformConnectionRegistration>) =>
      Queue.offer(snapshots, registrations).pipe(Effect.asVoid),
    setPlatformSuspended: (environmentId: EnvironmentId, suspended: boolean) =>
      Queue.offer(changes, `${suspended ? "suspend" : "resume"} ${environmentId}`).pipe(
        Effect.asVoid,
      ),
    setEnabled: (environmentId: EnvironmentId, enabled: boolean) =>
      Queue.offer(changes, `${enabled ? "enable" : "disable"} ${environmentId}`).pipe(
        Effect.asVoid,
      ),
    retryNow: (environmentId: EnvironmentId) =>
      Queue.offer(changes, `retry ${environmentId}`).pipe(Effect.asVoid),
  };
  return { registry, snapshots, changes };
});

const memoryStore = (initial: MeshMachinesDocument) => {
  let document = initial;
  const store: MeshMachineStore = {
    read: Effect.sync(() => document),
    update: (transform) =>
      Effect.sync(() => {
        document = transform(document);
        return document;
      }),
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
  }) => Effect.Effect<void, E>,
  options: Partial<Follower.MeshFollowerOptions> = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sessions = yield* Queue.unbounded<string>();
      const driver = makeNative(fake, sessions);
      const { registry, snapshots, changes } = yield* makeRegistry;
      const memory = memoryStore(initial);
      const follower = yield* Follower.make({ clientVersion: "0.2.0", ...options }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(Follower.MeshNativeClient, driver.native),
            Layer.succeed(Follower.MeshMachineStoreService, memory.store),
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry as never),
          ),
        ),
      );
      yield* test({ follower, driver, snapshots, changes, sessions, stored: memory.current });
    }),
  );

/** Retries a millisecond apart, on the real clock: the test waits on events, never on time. */
const quickBackoff = { initialBackoff: "1 millis", maxBackoff: "4 millis" } as const;

const fake = (overrides: Partial<Fake> = {}): Fake => ({
  forwardedDial: true,
  session: async () => guardedGrant,
  descriptor: async () => descriptor(envA, "Studio"),
  forget: async () => undefined,
  setForwarding: async () => undefined,
  ports: new Map([[A, 50_001]]),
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
      ({ snapshots, changes }) =>
        Effect.gen(function* () {
          const seeded = machineIn(yield* Queue.take(snapshots), envA);
          expect(seeded?.suspended).toBe(true);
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
        expect(driver.calls).toEqual(["session a", "forward a true"]);
        let latest = yield* Queue.take(snapshots);
        while (machineIn(latest, envA)?.credential.token !== "fresh")
          latest = yield* Queue.take(snapshots);
        expect(machineIn(latest, envA)?.unsupported).toBeUndefined();
      }),
    ),
  );

  it.effect("keeps every listener refusing on a Mesh Core without the forwarded dial", () =>
    run(fake({ forwardedDial: false }), stored(), ({ driver, snapshots, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        // The grant is read, but nothing may forward: the machine is blocked instead.
        expect(driver.calls).not.toContain("forward a true");
        expect(driver.calls).toContain("forward a false");
        let latest = yield* Queue.take(snapshots);
        while (machineIn(latest, envA)?.unsupported === undefined)
          latest = yield* Queue.take(snapshots);
        expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
          /cannot reach paired machines/,
        );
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
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          expect(driver.calls).not.toContain("forward a true");
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA)?.unsupported === undefined)
            latest = yield* Queue.take(snapshots);
          expect(machineIn(latest, envA)?.unsupported?.versionSkew).toMatchObject({
            behind: "server",
            serverVersion: "0.1.9",
          });
        }),
    ),
  );

  it.effect("stops asking a machine that denied this phone", () =>
    run(
      fake({ session: () => Promise.reject(nativeFailure("denied")) }),
      stored(),
      ({ driver, snapshots, changes }) =>
        Effect.gen(function* () {
          yield* until(changes, `resume ${envA}`);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA)?.unsupported === undefined)
            latest = yield* Queue.take(snapshots);
          expect(machineIn(latest, envA)?.unsupported?.reason).toMatch(
            /no longer accepts this phone/,
          );
          // Neither time nor a status change asks it again.
          yield* TestClock.adjust("5 minutes");
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
          driver.emitPaired([{ instanceId: A, name: "studio" }]);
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
      ({ driver, snapshots, stored: current }) =>
        Effect.gen(function* () {
          expect(yield* Queue.take(snapshots)).toEqual([]);
          yield* Effect.promise(() => driver.pairedReady);
          driver.emitPaired([{ instanceId: B, name: "laptop" }]);
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envB) === undefined) latest = yield* Queue.take(snapshots);
          expect(machineIn(latest, envB)?.target.label).toBe("Laptop");
          expect(current().machines).toEqual([
            { instanceId: B, environmentId: envB, label: "Laptop", enabled: true },
          ]);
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

  it.effect("forgets a machine in Mesh Core first, then drops its registration", () =>
    run(
      fake({ session: () => new Promise(() => undefined) }),
      stored(),
      ({ follower, driver, snapshots, stored: current }) =>
        Effect.gen(function* () {
          yield* Queue.take(snapshots);
          yield* follower.forget(envA);
          expect(driver.calls).toContain("forget a");
          let latest = yield* Queue.take(snapshots);
          while (machineIn(latest, envA) !== undefined) latest = yield* Queue.take(snapshots);
          expect(current().machines).toEqual([]);
        }),
    ),
  );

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

  it.effect("leaves a switched-off machine alone, and follows it again once switched on", () =>
    run(fake(), stored(false), ({ follower, driver, changes }) =>
      Effect.gen(function* () {
        yield* until(changes, `disable ${envA}`);
        expect(driver.calls).not.toContain("session a");
        yield* follower.setEnabled(envA, true);
        yield* until(changes, `resume ${envA}`);
        expect(driver.calls).toEqual(["session a", "forward a true"]);
      }),
    ),
  );

  it.effect("suspends a live binding before it is retired, and never resumes it", () => {
    let sessionsAsked = 0;
    let descriptorsRead = 0;
    return run(
      fake({
        // The second session's new token says the server restarted, and its descriptor moved.
        session: async () => {
          sessionsAsked += 1;
          return sessionsAsked === 1
            ? guardedGrant
            : { ...guardedGrant, body: guardedGrant.body.replace("fresh", "rotated") };
        },
        descriptor: async () => {
          descriptorsRead += 1;
          return descriptor(descriptorsRead === 1 ? envA : envB, "Studio");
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
          return descriptor(descriptorsRead === 1 ? envB : envA, "Studio");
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

  it.effect("suspends a machine Mesh Core no longer pairs, and keeps its binding", () =>
    run(fake(), stored(), ({ driver, changes, stored: current }) =>
      Effect.gen(function* () {
        yield* until(changes, `resume ${envA}`);
        yield* Effect.promise(() => driver.pairedReady);
        driver.emitPaired([]);
        yield* until(changes, `suspend ${envA}`);
        expect(driver.calls).toContain("forward a false");
        expect(current().machines).toHaveLength(1);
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
});
