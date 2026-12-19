import { MeshError, meshCall } from "./errors";
import { isInstanceId } from "./runtime";
import { parseU64 } from "./status";
import type {
  ListenerMode,
  NativeExchangeResponse,
  NativeLifecycleEvent,
  NativeListener,
  NativeMachineEvent,
  NoliMeshNativeModule,
} from "./types";

/**
 * The requests `exchange()` may make over an unforwarded dial: the session,
 * the update status and request, and the descriptor. The native module
 * refuses anything else (`not_allowed`), whatever this type says, because
 * an unforwarded stream carries this phone's Mesh identity.
 */
export type ExchangeRequest =
  | { readonly method: "POST"; readonly path: "/api/mesh/session"; readonly body: string }
  | { readonly method: "GET"; readonly path: "/api/mesh/update" }
  | { readonly method: "POST"; readonly path: "/api/mesh/update"; readonly body?: string }
  | { readonly method: "GET"; readonly path: "/.well-known/noli/environment" };

export const SESSION_PATH = "/api/mesh/session";
export const UPDATE_PATH = "/api/mesh/update";
export const DESCRIPTOR_PATH = "/.well-known/noli/environment";

export type ExchangeResponse = NativeExchangeResponse;

export interface MeshListener {
  readonly instanceId: string;
  /**
   * The loopback port, or 0 while the listener is unbound: a rebind on
   * resume could bind neither its own port nor a new one. `bind()` binds it
   * again; until then the machine has no route.
   */
  readonly port: number;
  readonly mode: ListenerMode;
  /** After a rebind, the port it left, when it moved. */
  readonly previousPort?: number;
}

export interface MachineEvent extends MeshListener {
  readonly reason: "denied" | "guard_lost";
}

export interface LifecycleEvent {
  readonly phase: "background" | "foreground";
  /** Decimal u64; it moves at every background and foreground. */
  readonly epoch: string;
  readonly listeners: readonly MeshListener[];
}

/**
 * The loopback route to each paired machine (`.noli-port/PORT-PLAN.md`
 * §5.2), as the route follower drives it:
 *
 * - `bind` once per machine and process; the listener starts refusing and
 *   stays bound, so its port never changes hands while the app runs.
 * - `exchange` the session, update or descriptor over an unforwarded dial.
 * - `setForwarding(true)` only after a fresh session grant: the native
 *   module itself refuses it (`no_guard`) unless this machine answered
 *   `POST /api/mesh/session` with 200 and `forwardedGuard: true` since the
 *   app last came to the foreground, and refuses it in the background
 *   (`background`) and without a forwarded dial (`unsupported`).
 * - `onMachineChanged`: a listener stopped forwarding on its own (`denied`,
 *   `guard_lost`).
 * - `onLifecycle`: `background` (every listener refuses, work in flight is
 *   abandoned) and `foreground` (the node resumed, listeners rebound and
 *   still refusing). After `foreground`, each machine needs `waitReady`, a
 *   fresh session, then `setForwarding(true)`.
 */
export interface MeshMachines {
  bind(instanceId: string): Promise<MeshListener>;
  setForwarding(instanceId: string, forwarding: boolean): Promise<MeshListener>;
  listeners(): Promise<readonly MeshListener[]>;
  /** Where the app is now: for a JavaScript runtime that starts or reloads late. */
  lifecycle(): Promise<LifecycleEvent>;
  /** `noli_mesh_wait_ready` on the machine's own thread; `cancelled` if the app went to the background. */
  waitReady(instanceId: string, timeoutMs: number): Promise<void>;
  exchange(instanceId: string, request: ExchangeRequest): Promise<ExchangeResponse>;
  onMachineChanged(listener: (event: MachineEvent) => void): () => void;
  onLifecycle(listener: (event: LifecycleEvent) => void): () => void;
}

export type MachinesNative = Pick<
  NoliMeshNativeModule,
  | "bindListener"
  | "setForwarding"
  | "listeners"
  | "lifecycle"
  | "waitReady"
  | "exchange"
  | "addListener"
>;

function isPort(port: number, options: { allowUnbound: boolean }): boolean {
  return Number.isInteger(port) && port >= (options.allowUnbound ? 0 : 1) && port <= 65535;
}

/** The listener's base URLs: plain HTTP and WebSocket on loopback, never anything else. */
export function listenerUrls(port: number): { httpBaseUrl: string; wsBaseUrl: string } {
  if (!isPort(port, { allowUnbound: false })) {
    throw new MeshError("invalid_argument", `Not a listener port: ${port}.`);
  }
  return { httpBaseUrl: `http://127.0.0.1:${port}`, wsBaseUrl: `ws://127.0.0.1:${port}` };
}

const MODES: readonly ListenerMode[] = ["refusing", "forwarding"];

function listener(value: NativeListener): MeshListener {
  if (!isInstanceId(value.instanceId) || !MODES.includes(value.mode)) {
    throw new MeshError(
      "internal",
      "The native module described a listener this app does not read.",
    );
  }
  // 0 is an unbound listener, not an error: one failed rebind must not hide the others.
  if (!isPort(value.port, { allowUnbound: true })) {
    throw new MeshError(
      "internal",
      `The native module described a listener on port ${value.port}.`,
    );
  }
  return value.previousPort === undefined
    ? { instanceId: value.instanceId, port: value.port, mode: value.mode }
    : {
        instanceId: value.instanceId,
        port: value.port,
        mode: value.mode,
        previousPort: value.previousPort,
      };
}

function lifecycleEvent(value: NativeLifecycleEvent): LifecycleEvent {
  if (value.phase !== "background" && value.phase !== "foreground") {
    throw new MeshError("internal", `Unknown lifecycle phase ${JSON.stringify(value.phase)}.`);
  }
  return {
    phase: value.phase,
    epoch: parseU64(value.epoch, "lifecycle epoch"),
    listeners: value.listeners.map(listener),
  };
}

function machineEvent(value: NativeMachineEvent): MachineEvent {
  if (value.reason !== "denied" && value.reason !== "guard_lost") {
    throw new MeshError("internal", `Unknown machine event ${JSON.stringify(value.reason)}.`);
  }
  return { ...listener(value), reason: value.reason };
}

function requireInstance(instanceId: string): void {
  if (!isInstanceId(instanceId)) {
    throw new MeshError("invalid_argument", "A paired machine is named by its 64-hex instance id.");
  }
}

export function createMachines(native: MachinesNative): MeshMachines {
  const checked = async <T>(instanceId: string, call: () => Promise<T>): Promise<T> => {
    requireInstance(instanceId);
    return meshCall(call);
  };
  return {
    bind: (instanceId) => checked(instanceId, () => native.bindListener(instanceId)).then(listener),
    setForwarding: (instanceId, forwarding) =>
      checked(instanceId, () => native.setForwarding(instanceId, forwarding)).then(listener),
    listeners: async () => (await meshCall(() => native.listeners())).map(listener),
    lifecycle: async () => lifecycleEvent(await meshCall(() => native.lifecycle())),
    waitReady: (instanceId, timeoutMs) =>
      checked(instanceId, () =>
        native.waitReady(instanceId, Math.max(0, Math.min(60_000, Math.trunc(timeoutMs)))),
      ),
    exchange: (instanceId, request) =>
      checked(instanceId, () =>
        native.exchange(
          instanceId,
          request.method,
          request.path,
          "body" in request && request.body !== undefined ? request.body : null,
        ),
      ),
    onMachineChanged(handler) {
      const subscription = native.addListener("machineChanged", (event: NativeMachineEvent) => {
        handler(machineEvent(event));
      });
      return () => subscription.remove();
    },
    onLifecycle(handler) {
      const subscription = native.addListener("lifecycle", (event: NativeLifecycleEvent) => {
        handler(lifecycleEvent(event));
      });
      return () => subscription.remove();
    },
  };
}
