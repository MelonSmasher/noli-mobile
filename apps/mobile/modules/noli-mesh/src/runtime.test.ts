import { describe, expect, it, vi } from "vite-plus/test";

import { MeshError } from "./errors";
import { type RuntimeNative, createRuntimeClient } from "./runtime";
import type { StatusSnapshot } from "./status";
import type { NativeStatusSnapshot } from "./types";

const status = (state: string) =>
  JSON.stringify({
    enabled: state !== "disabled",
    state,
    auth_url: null,
    error: null,
    instance_id: "a".repeat(64),
    name: "Noli",
    peers: [],
    servers: [],
    controllers: [],
    pairings: [],
  });

interface Pending {
  readonly after: string;
  readonly resolve: (value: NativeStatusSnapshot) => void;
  readonly reject: (error: unknown) => void;
}

/** A native module whose status calls the test answers one by one. */
function fakeNative() {
  const pending: Pending[] = [];
  const calls: string[] = [];
  const waiters: Array<{ readonly ready: () => boolean; readonly resolve: () => void }> = [];
  let started = false;
  /** Settles once `ready` holds, checked as each status call arrives. */
  const when = (ready: () => boolean) =>
    ready() ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ ready, resolve }));
  const arrived = () => {
    for (const waiter of waiters.filter((candidate) => candidate.ready())) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  const native: RuntimeNative = {
    start: vi.fn(async () => {
      const opened = !started;
      started = true;
      return { abiVersion: 2, opens: 1, opened, forwardedDial: true };
    }),
    enable: vi.fn(async () => undefined),
    login: vi.fn(async () => {
      throw Object.assign(new Error("Not valid now"), { code: "state" });
    }),
    disconnect: vi.fn(async () => undefined),
    discover: vi.fn(async () => undefined),
    pairStart: vi.fn(async () => "{}"),
    pairConfirm: vi.fn(async () => undefined),
    pairCancel: vi.fn(async () => undefined),
    forget: vi.fn(async () => undefined),
    reset: vi.fn(async () => {
      throw Object.assign(new Error("keystore locked"), { code: "key_locked" });
    }),
    acknowledgeStateReset: vi.fn(async () => undefined),
    status: vi.fn(async () => status("online")),
    discardProtectedState: vi.fn(async () => {
      throw Object.assign(new Error("open"), { code: "busy" });
    }),
    diagnostics: vi.fn(),
    nextStatus: vi.fn((after: string) => {
      calls.push(after);
      if (!started) {
        arrived();
        return Promise.reject(Object.assign(new Error("not started"), { code: "not_started" }));
      }
      const { promise, resolve, reject } = Promise.withResolvers<NativeStatusSnapshot>();
      pending.push({ after, resolve, reject });
      arrived();
      return promise;
    }),
  };
  /** A status call is waiting (a retry after a failure comes after the client's pause). */
  const waiting = () => when(() => pending.length > 0);
  /** Answers the waiting call, then waits until the client, having handled it, asks again. */
  const answer = async (seq: string, state: string) => {
    await waiting();
    const asked = calls.length;
    pending.shift()!.resolve({ seq, json: status(state) });
    await when(() => calls.length > asked);
  };
  /** Mesh Core loses the node: the waiting call fails `handle`, and the next start opens anew. */
  const lose = async () => {
    await waiting();
    started = false;
    pending.shift()!.reject(Object.assign(new Error("handle"), { code: "handle" }));
  };
  return { native, pending, calls, waiting, answer, lose };
}

describe("createRuntimeClient", () => {
  it("keeps one status call outstanding however many screens subscribe", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    const first: StatusSnapshot[] = [];
    const second: StatusSnapshot[] = [];
    client.subscribe((snapshot) => first.push(snapshot));
    client.subscribe((snapshot) => second.push(snapshot));
    await fake.waiting();
    expect(fake.pending).toHaveLength(1);

    await fake.answer("1", "disabled");
    expect(fake.pending).toHaveLength(1);
    expect(fake.calls).toEqual(["0", "1"]);
    expect(first.map((s) => s.status.state)).toEqual(["disabled"]);
    expect(second.map((s) => s.status.state)).toEqual(["disabled"]);
  });

  it("asks for the next snapshot by the exact u64 string, beyond 2^53", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    const seen: string[] = [];
    client.subscribe((snapshot) => seen.push(snapshot.seq));
    await fake.answer("9007199254740993", "starting");
    await fake.answer("18446744073709551615", "needs_login");
    expect(seen).toEqual(["9007199254740993", "18446744073709551615"]);
    expect(fake.calls).toEqual(["0", "9007199254740993", "18446744073709551615"]);
  });

  it("never delivers a snapshot older than or equal to the one it has", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    const seen: string[] = [];
    client.subscribe((snapshot) => seen.push(snapshot.seq));
    await fake.answer("9007199254740993", "starting");
    await fake.answer("9007199254740992", "online"); // would compare equal as doubles
    await fake.answer("9007199254740993", "online");
    expect(seen).toEqual(["9007199254740993"]);
    expect(client.latest()?.status.state).toBe("starting");
  });

  it("waits for start when subscribed first, then follows the stream", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    const errors: string[] = [];
    const states: string[] = [];
    client.subscribe(
      (snapshot) => states.push(snapshot.status.state),
      (error) => errors.push(error.code),
    );
    await expect.poll(() => errors).toEqual(["not_started"]);
    expect(fake.pending).toHaveLength(0);

    await client.start();
    await fake.answer("1", "disabled");
    expect(states).toEqual(["disabled"]);
  });

  it("keeps following when a start lands while a not-started answer is on its way", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    // The first status call is out and will fail `not_started`, but only after the start succeeded.
    const late = Promise.withResolvers<NativeStatusSnapshot>();
    vi.mocked(fake.native.nextStatus).mockImplementationOnce(() => late.promise);
    const states: string[] = [];
    const errors: string[] = [];
    client.subscribe(
      (snapshot) => states.push(snapshot.status.state),
      (error) => errors.push(error.code),
    );
    await client.start();
    late.reject(Object.assign(new Error("not started"), { code: "not_started" }));
    await fake.answer("1", "disabled");
    expect(states).toEqual(["disabled"]);
    // Stale once the start landed: not reported as the node being closed.
    expect(errors).toEqual([]);
  });

  it("follows a node opened again from its first snapshot, though it numbers them anew", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    const states: string[] = [];
    const errors: string[] = [];
    await client.start();
    client.subscribe(
      (snapshot) => states.push(snapshot.status.state),
      (error) => errors.push(error.code),
    );
    await fake.answer("7", "online");
    await fake.lose();
    await expect.poll(() => errors).toEqual(["handle"]);
    // Opened again: its first snapshot is seq 1, below the lost node's 7.
    await client.start();
    await fake.answer("1", "starting");
    expect(states).toEqual(["online", "starting"]);
    expect(fake.calls.at(-2)).toBe("0");
  });

  it("forgets a closed node's status, so a screen opened before the next start asks from 0", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    await client.start();
    const first = client.subscribe(() => undefined);
    await fake.answer("7", "online");
    await fake.lose();
    await expect.poll(() => client.latest()).toBeNull();
    first();
    // A screen subscribing now gets no dead node's status, and asks the next node from the start.
    const states: string[] = [];
    client.subscribe((snapshot) => states.push(snapshot.status.state));
    expect(states).toEqual([]);
    expect(fake.calls.at(-1)).toBe("0");
  });

  it("drops a snapshot of the node a start replaced, though it arrives after the start", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    await client.start();
    const states: string[] = [];
    client.subscribe((snapshot) => states.push(snapshot.status.state));
    await fake.answer("1", "starting");
    await fake.waiting();
    // The node is replaced while a status call is out on it; its answer comes in after the start.
    const outstanding = fake.pending.shift()!;
    vi.mocked(fake.native.start).mockResolvedValueOnce({
      abiVersion: 2,
      opens: 2,
      opened: true,
      forwardedDial: true,
    });
    await client.start();
    const asked = fake.calls.length;
    outstanding.resolve({ seq: "9", json: status("online") });
    await expect.poll(() => fake.calls.length).toBeGreaterThan(asked);
    expect(fake.calls.at(-1)).toBe("0");
    expect(client.latest()).toBeNull();
    await fake.answer("1", "disabled");
    expect(states).toEqual(["starting", "disabled"]);
  });

  it("keeps the stream going for everyone when one subscriber throws", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    // The subscriber's error is rethrown on its own; capture it instead of failing the run.
    const rethrown: unknown[] = [];
    vi.stubGlobal("queueMicrotask", (task: () => void) => {
      try {
        task();
      } catch (error) {
        rethrown.push(error);
      }
    });
    try {
      const seen: string[] = [];
      client.subscribe(() => {
        throw new Error("a broken screen");
      });
      client.subscribe((snapshot) => seen.push(snapshot.status.state));
      await fake.answer("1", "disabled");
      await fake.answer("2", "online");
      expect(seen).toEqual(["disabled", "online"]);
      expect(rethrown).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives a subscriber added during a notification each snapshot once", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    const late: string[] = [];
    let added = false;
    client.subscribe(() => {
      if (added) return;
      added = true;
      // It hears the snapshot under way on subscribing; the notification under way skips it.
      client.subscribe((snapshot) => late.push(snapshot.seq));
    });
    await fake.answer("1", "disabled");
    await fake.answer("2", "online");
    expect(late).toEqual(["1", "2"]);
  });

  it("stops asking once nobody listens", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.start();
    const unsubscribe = client.subscribe(() => undefined);
    await fake.waiting();
    unsubscribe();
    fake.pending.shift()!.resolve({ seq: "1", json: status("disabled") });
    await expect.poll(() => client.latest()?.seq).toBe("1");
    expect(fake.pending).toHaveLength(0);
    expect(fake.calls).toEqual(["0"]);
  });

  it("rejects commands with typed mesh errors", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await expect(client.login()).rejects.toEqual(expect.any(MeshError));
    await expect(client.login()).rejects.toMatchObject({ code: "state" });
  });

  it("drops a malformed snapshot and keeps polling", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native, { retryMs: 0 });
    await client.start();
    const errors: string[] = [];
    const states: string[] = [];
    client.subscribe(
      (snapshot) => states.push(snapshot.status.state),
      (error) => errors.push(error.code),
    );
    await fake.waiting();
    fake.pending.shift()!.resolve({ seq: "1", json: status("rebooting") });
    await fake.answer("2", "online");
    expect(errors).toEqual(["internal"]);
    expect(states).toEqual(["online"]);
  });

  it("forgets a machine only by its 64-hex instance id, never by a name", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await client.forget("b".repeat(64));
    expect(fake.native.forget).toHaveBeenCalledWith("b".repeat(64));
    for (const bad of ["studio", "B".repeat(64), "b".repeat(63), ""]) {
      await expect(client.forget(bad)).rejects.toMatchObject({ code: "invalid_argument" });
    }
    expect(fake.native.forget).toHaveBeenCalledTimes(1);
  });

  it("passes reset and discard failures through with their codes", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await expect(client.reset()).rejects.toMatchObject({ code: "key_locked" });
    await expect(client.discardProtectedState()).rejects.toMatchObject({ code: "busy" });
    await expect(client.acknowledgeStateReset()).resolves.toBeUndefined();
  });

  it("reads the node's status now, parsed, without touching the stream", async () => {
    const fake = fakeNative();
    const client = createRuntimeClient(fake.native);
    await expect(client.status()).resolves.toMatchObject({
      state: "online",
      instance_id: "a".repeat(64),
    });
    expect(client.latest()).toBeNull();
    vi.mocked(fake.native.status).mockResolvedValueOnce("{");
    await expect(client.status()).rejects.toBeInstanceOf(TypeError);
  });
});
