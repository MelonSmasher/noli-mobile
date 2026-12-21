import { describe, expect, it, vi } from "vite-plus/test";

import { MeshError } from "./errors";
import {
  DESCRIPTOR_PATH,
  SESSION_PATH,
  createMachines,
  listenerUrls,
  type MachinesNative,
} from "./machines";
import type { NativeLifecycleEvent, NativeListener, NativeMachineEvent } from "./types";

const A = "a".repeat(64);
const B = "b".repeat(64);

type Handler = (event: never) => void;

function fakeNative() {
  const handlers = new Map<string, Set<Handler>>();
  const listener = (
    instanceId: string,
    port: number,
    mode: "refusing" | "forwarding",
  ): NativeListener => ({
    instanceId,
    port,
    mode,
  });
  const native = {
    bindListener: vi.fn(async (instanceId: string) => listener(instanceId, 50_001, "refusing")),
    setForwarding: vi.fn(async (instanceId: string, forwarding: boolean) => {
      if (forwarding) throw Object.assign(new Error("no guard"), { code: "no_guard" });
      return listener(instanceId, 50_001, "refusing");
    }),
    listeners: vi.fn(async () => [
      listener(A, 50_001, "forwarding"),
      listener(B, 50_002, "refusing"),
    ]),
    lifecycle: vi.fn(async (): Promise<NativeLifecycleEvent> => ({
      phase: "foreground",
      epoch: "3",
      listeners: [],
    })),
    waitReady: vi.fn(async () => undefined),
    exchange: vi.fn(async () => ({ status: 200, body: "{}" })),
    addListener: vi.fn((event: string, handler: Handler) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return { remove: () => set.delete(handler) };
    }),
  };
  const emit = (event: string, body: unknown) => {
    for (const handler of handlers.get(event) ?? []) handler(body as never);
  };
  return { native: native as unknown as MachinesNative & typeof native, emit, handlers };
}

describe("createMachines", () => {
  it("names machines only by their 64-hex instance id and never calls native otherwise", async () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    for (const bad of ["studio", A.toUpperCase(), "a".repeat(63), ""]) {
      await expect(machines.bind(bad)).rejects.toMatchObject({ code: "invalid_argument" });
      await expect(machines.setForwarding(bad, false)).rejects.toBeInstanceOf(MeshError);
      await expect(machines.waitReady(bad, 1000)).rejects.toMatchObject({
        code: "invalid_argument",
      });
      await expect(
        machines.exchange(bad, { method: "GET", path: DESCRIPTOR_PATH }),
      ).rejects.toMatchObject({ code: "invalid_argument" });
    }
    expect(fake.native.bindListener).not.toHaveBeenCalled();
    expect(fake.native.setForwarding).not.toHaveBeenCalled();
    expect(fake.native.waitReady).not.toHaveBeenCalled();
    expect(fake.native.exchange).not.toHaveBeenCalled();
  });

  it("binds a refusing listener and passes the native refusal to forward through, typed", async () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    await expect(machines.bind(A)).resolves.toEqual({
      instanceId: A,
      port: 50_001,
      mode: "refusing",
    });
    await expect(machines.setForwarding(A, true)).rejects.toMatchObject({
      name: "MeshError",
      code: "no_guard",
    });
    await expect(machines.setForwarding(A, false)).resolves.toMatchObject({ mode: "refusing" });
  });

  it("sends exchanges as method, path and body, with null for no body", async () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    await machines.exchange(A, {
      method: "POST",
      path: SESSION_PATH,
      body: '{"protocol":{"min":2,"max":2}}',
    });
    await machines.exchange(A, { method: "GET", path: DESCRIPTOR_PATH });
    await machines.exchange(A, { method: "POST", path: "/api/mesh/update" });
    expect(fake.native.exchange.mock.calls).toEqual([
      [A, "POST", SESSION_PATH, '{"protocol":{"min":2,"max":2}}'],
      [A, "GET", DESCRIPTOR_PATH, null],
      [A, "POST", "/api/mesh/update", null],
    ]);
  });

  it("clamps readiness waits to Mesh Core's 60 s bound", async () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    await machines.waitReady(A, 120_000);
    await machines.waitReady(A, -5);
    await machines.waitReady(A, 1500.7);
    await machines.waitReady(A, Number.POSITIVE_INFINITY);
    expect(fake.native.waitReady.mock.calls).toEqual([
      [A, 60_000],
      [A, 0],
      [A, 1500],
      [A, 60_000],
    ]);
    // NaN says nothing about how long: refused, not turned into "no wait".
    await expect(machines.waitReady(A, Number.NaN)).rejects.toMatchObject({
      code: "invalid_argument",
    });
    expect(fake.native.waitReady).toHaveBeenCalledTimes(4);
  });

  it("reads lifecycle events with their epoch as an exact u64 string", () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    const seen: unknown[] = [];
    const stop = machines.onLifecycle((event) => seen.push(event));
    fake.emit("lifecycle", {
      phase: "foreground",
      epoch: "9007199254740993",
      listeners: [{ instanceId: A, port: 50_003, mode: "refusing", previousPort: 50_001 }],
    } satisfies NativeLifecycleEvent);
    fake.emit("lifecycle", { phase: "background", epoch: "9007199254740994", listeners: [] });
    stop();
    fake.emit("lifecycle", { phase: "foreground", epoch: "9007199254740995", listeners: [] });
    expect(seen).toEqual([
      {
        phase: "foreground",
        epoch: "9007199254740993",
        listeners: [{ instanceId: A, port: 50_003, mode: "refusing", previousPort: 50_001 }],
      },
      { phase: "background", epoch: "9007199254740994", listeners: [] },
    ]);
  });

  it("turns a malformed lifecycle epoch into a MeshError", async () => {
    const fake = fakeNative();
    fake.native.lifecycle.mockResolvedValueOnce({
      phase: "foreground",
      epoch: "01",
      listeners: [],
    });
    const machines = createMachines(fake.native);
    const failure = await machines.lifecycle().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MeshError);
    expect(failure).toMatchObject({ code: "internal" });
  });

  it("keeps a foreground event whole when one listener could not be bound again", () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    const seen: unknown[] = [];
    machines.onLifecycle((event) => seen.push(event));
    fake.emit("lifecycle", {
      phase: "foreground",
      epoch: "4",
      listeners: [
        { instanceId: A, port: 0, mode: "refusing", previousPort: 50_001 },
        { instanceId: B, port: 50_002, mode: "refusing" },
      ],
    } satisfies NativeLifecycleEvent);
    expect(seen).toEqual([
      {
        phase: "foreground",
        epoch: "4",
        listeners: [
          { instanceId: A, port: 0, mode: "refusing", previousPort: 50_001 },
          { instanceId: B, port: 50_002, mode: "refusing" },
        ],
      },
    ]);
    expect(() => listenerUrls(0)).toThrow(MeshError);
  });

  it("reads machine events and refuses ones it does not know", () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    const seen: unknown[] = [];
    machines.onMachineChanged((event) => seen.push(event));
    fake.emit("machineChanged", {
      instanceId: B,
      port: 50_002,
      mode: "refusing",
      reason: "denied",
    } satisfies NativeMachineEvent);
    fake.emit("machineChanged", {
      instanceId: B,
      port: 0,
      mode: "refusing",
      previousPort: 50_002,
      reason: "unbound",
    } satisfies NativeMachineEvent);
    expect(seen).toEqual([
      { instanceId: B, port: 50_002, mode: "refusing", reason: "denied" },
      { instanceId: B, port: 0, mode: "refusing", previousPort: 50_002, reason: "unbound" },
    ]);
    seen.length = 1;
    // A malformed event never throws into the native emitter; it goes to onError.
    const errors: MeshError[] = [];
    machines.onMachineChanged(
      () => undefined,
      (error) => errors.push(error),
    );
    expect(() =>
      fake.emit("machineChanged", {
        instanceId: B,
        port: 50_002,
        mode: "refusing",
        reason: "other",
      }),
    ).not.toThrow();
    expect(() =>
      fake.emit("machineChanged", { instanceId: B, port: -1, mode: "refusing", reason: "denied" }),
    ).not.toThrow();
    // A previous port is a real port, never 0.
    expect(() =>
      fake.emit("machineChanged", {
        instanceId: B,
        port: 0,
        mode: "refusing",
        previousPort: 0,
        reason: "unbound",
      }),
    ).not.toThrow();
    expect(seen).toHaveLength(1);
    expect(errors.map((error) => error.code)).toEqual(["internal", "internal", "internal"]);
  });

  it("lists listeners and the current lifecycle", async () => {
    const fake = fakeNative();
    const machines = createMachines(fake.native);
    await expect(machines.listeners()).resolves.toEqual([
      { instanceId: A, port: 50_001, mode: "forwarding" },
      { instanceId: B, port: 50_002, mode: "refusing" },
    ]);
    await expect(machines.lifecycle()).resolves.toEqual({
      phase: "foreground",
      epoch: "3",
      listeners: [],
    });
  });
});

describe("listenerUrls", () => {
  it("is plain HTTP and WebSocket on 127.0.0.1 only", () => {
    expect(listenerUrls(50_001)).toEqual({
      httpBaseUrl: "http://127.0.0.1:50001",
      wsBaseUrl: "ws://127.0.0.1:50001",
    });
    for (const bad of [0, -1, 65_536, 1.5, Number.NaN]) {
      expect(() => listenerUrls(bad)).toThrow(MeshError);
    }
  });
});
