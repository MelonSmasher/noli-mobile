import type { Pairing } from "@melonsmasher/noli-contracts";
import type { CameraAccess } from "../../../../modules/noli-qr-scanner";

import {
  type MachinesSnapshot,
  MeshError,
  type MeshErrorCode,
  type NetworkAvailability,
  type NodeStatus,
  type StatusSnapshot,
} from "../../../../modules/noli-runtime";
import type { MeshPort } from "../port";
import type { CacheLeftovers, LocalData } from "../recovery";

/** Tests only: a node and machines the test sets, recording every command. */
export interface FakePort {
  readonly port: MeshPort;
  readonly data: LocalData;
  /** Commands in the order they ran, with their argument. */
  readonly calls: string[];
  setStatus(status: Partial<NodeStatus> | null): void;
  setMachines(snapshot: MachinesSnapshot | null): void;
  /**
   * Makes the next call of `command` reject with `code`. `committed`, if
   * given, is a change the core made before the failure it reports: the node's
   * status reads it at once, while its snapshot hasn't been streamed yet.
   * `unrelated`, if given, is a snapshot streamed during the call.
   */
  failNext(
    command: string,
    code: MeshErrorCode,
    message?: string,
    effects?: { committed?: Partial<NodeStatus>; unrelated?: Partial<NodeStatus> },
  ): void;
  /** Streams the node's current status (the snapshot a committed change published). */
  publish(): void;
  /** The status the next successful call of `command` publishes. */
  onNext(command: string, status: Partial<NodeStatus>): void;
  network: NetworkAvailability;
  /** What the next successful clearCache reports as left over. */
  leftovers: CacheLeftovers;
  /** What the next camera request answers. */
  camera: CameraAccess;
  /** Holds the next call of `command` until the returned release is called. */
  hold(command: string): () => void;
}

export const PHONE = "Pixel 6";
export const SERVER_A = "a".repeat(64);
export const SERVER_B = "b".repeat(64);
export const REQUEST = "r".repeat(32);

export function baseStatus(overrides: Partial<NodeStatus> = {}): NodeStatus {
  return {
    enabled: false,
    state: "disabled",
    auth_url: null,
    error: null,
    instance_id: "f".repeat(64),
    name: PHONE,
    peers: [],
    servers: [],
    controllers: [],
    pairings: [],
    ...overrides,
  };
}

export function pairing(overrides: Partial<Pairing> = {}): Pairing {
  return {
    request_id: REQUEST,
    peer_id: "n1",
    instance_id: SERVER_A,
    name: "studio",
    direction: "outgoing",
    code: "3f9a-1c0e-7b2d-4a68",
    state: "pending",
    expires_ms: Date.now() + 120_000,
    error: null,
    ...overrides,
  };
}

export function fakePort(initial: Partial<NodeStatus> | null = {}): FakePort {
  let seq = 0;
  let snapshot: StatusSnapshot | null = null;
  let machines: MachinesSnapshot | null = null;
  const statusListeners = new Set<() => void>();
  const machineListeners = new Set<() => void>();
  const failures = new Map<
    string,
    { error: MeshError; committed?: Partial<NodeStatus>; unrelated?: Partial<NodeStatus> }
  >();
  /** What the node's status reads now; the stream can lag behind it. */
  let current: NodeStatus | null = null;
  const effects = new Map<string, Partial<NodeStatus>>();
  const calls: string[] = [];
  const holds = new Map<string, Promise<void>>();

  const stream = (status: NodeStatus | null) => {
    seq += 1;
    snapshot = status === null ? null : { seq: String(seq), status };
    for (const listener of statusListeners) listener();
  };
  const setStatus = (status: Partial<NodeStatus> | null) => {
    current = status === null ? null : baseStatus(status);
    stream(current);
  };
  setStatus(initial);

  const command =
    (name: string) =>
    async (arg?: string): Promise<void> => {
      calls.push(arg === undefined ? name : `${name} ${arg}`);
      const held = holds.get(name);
      if (held) {
        holds.delete(name);
        await held;
      }
      const failure = failures.get(name);
      if (failure) {
        failures.delete(name);
        if (failure.unrelated) stream(baseStatus(failure.unrelated));
        if (failure.committed) current = baseStatus(failure.committed);
        throw failure.error;
      }
      const effect = effects.get(name);
      if (effect) {
        effects.delete(name);
        setStatus(effect);
      }
    };

  const fake: FakePort = {
    calls,
    network: "available",
    leftovers: { filesLeft: 0, refreshError: null },
    camera: "granted",
    setStatus,
    setMachines(next) {
      machines = next;
      for (const listener of machineListeners) listener();
    },
    failNext(name, code, message = `${name} refused`, effects = {}) {
      failures.set(name, { error: new MeshError(code, message), ...effects });
    },
    publish() {
      stream(current);
    },
    onNext(name, status) {
      effects.set(name, status);
    },
    hold(name) {
      let release = () => {};
      holds.set(name, new Promise<void>((resolve) => (release = resolve)));
      return () => release();
    },
    port: {
      start: command("start"),
      enable: command("enable"),
      login: command("login"),
      disconnect: command("disconnect"),
      discover: command("discover"),
      pairStart: command("pairStart"),
      pairConfirm: command("pairConfirm"),
      pairCancel: command("pairCancel"),
      forget: command("forget"),
      reset: command("reset"),
      acknowledgeStateReset: command("acknowledgeStateReset"),
      discardProtectedState: command("discardProtectedState"),
      status: async () => {
        if (current === null) throw new MeshError("not_started", "not started");
        return current;
      },
      network: async () => fake.network,
      openSignIn: command("openSignIn"),
      requestCameraAccess: async () => {
        calls.push("requestCameraAccess");
        return fake.camera;
      },
      subscribeStatus(onChange) {
        statusListeners.add(onChange);
        return () => statusListeners.delete(onChange);
      },
      latestStatus: () => snapshot,
      subscribeMachines(onChange) {
        machineListeners.add(onChange);
        return () => machineListeners.delete(onChange);
      },
      latestMachines: () => machines,
    },
    data: {
      forgetServer: command("data.forgetServer"),
      clearCache: async () => {
        await command("data.clearCache")();
        return fake.leftovers;
      },
    },
  };
  return fake;
}
