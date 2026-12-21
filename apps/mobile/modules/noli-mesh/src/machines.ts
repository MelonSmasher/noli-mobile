import { MeshError, isMeshError, meshError, meshCall } from "./errors";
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
  /**
   * The port it had, when it moved: after a rebind on resume that landed on
   * another port, or after the listener failed (`unbound`). Another app may
   * own that port now: drop everything that points at it (registrations,
   * cached URLs) and use `port` (or `bind` again, if `port` is 0).
   */
  readonly previousPort?: number;
}

/**
 * `denied`: the machine refused this phone. `guard_lost`: a session answer without `forwardedGuard:
 * true` (not a 200, no guard, unreadable, or a stream dropped before it: retry). `unbound` (iOS): the
 * listener failed and refuses on port 0, its connections kept up until you suspend the registration
 * and `bind` again (on `previousPort` if still free), which closes them; then take a fresh session.
 */
export interface MachineEvent extends MeshListener {
  readonly reason: "denied" | "guard_lost" | "unbound";
}

export interface LifecycleEvent {
  readonly phase: "background" | "foreground";
  /** Decimal u64; it moves at every background and foreground. */
  readonly epoch: string;
  readonly listeners: readonly MeshListener[];
}

/**
 * The loopback route to each paired machine, as §5.2's follower drives it: `bind`, a fresh session
 * over `exchange`, then `setForwarding(true)`. The native module enforces the rules itself: it
 * refuses forwarding without a fresh guarded grant, in the background, or without a forwarded dial.
 */
export interface MeshMachines {
  /**
   * Once per machine and process, before its first session (an answer for an unbound machine grants
   * nothing). The listener starts refusing and keeps its port while the app runs. A port of 0 is
   * unbound: `bind` it again.
   */
  bind(instanceId: string): Promise<MeshListener>;
  /**
   * `true` only after this machine answered `POST /api/mesh/session` with 200 and `forwardedGuard:
   * true` since the app last came to the foreground (`no_guard`); not in the background
   * (`background`), without a forwarded dial (`unsupported`) or while unbound (`bind_failed`).
   */
  setForwarding(instanceId: string, forwarding: boolean): Promise<MeshListener>;
  listeners(): Promise<readonly MeshListener[]>;
  /** Where the app is now: for a JavaScript runtime that starts or reloads late. */
  lifecycle(): Promise<LifecycleEvent>;
  /**
   * `noli_mesh_wait_ready` on the machine's own thread; `cancelled` if the
   * app went to the background. The timeout is clamped to 0–60 000 ms
   * (Infinity waits the full 60 s); NaN is `invalid_argument`.
   */
  waitReady(instanceId: string, timeoutMs: number): Promise<void>;
  /** The session, update or descriptor request, over an unforwarded dial. */
  exchange(instanceId: string, request: ExchangeRequest): Promise<ExchangeResponse>;
  /**
   * A listener stopped forwarding on its own (see `MachineEvent`). `onError` hears an event the
   * native module sent in a shape this API does not read.
   */
  onMachineChanged(
    listener: (event: MachineEvent) => void,
    onError?: (error: MeshError) => void,
  ): () => void;
  /**
   * `background`: every listener refuses and work in flight is abandoned. `foreground`: the node
   * resumed and the listeners were rebound, still refusing; each machine needs `waitReady`, a fresh
   * session, then `setForwarding(true)`.
   */
  onLifecycle(
    listener: (event: LifecycleEvent) => void,
    onError?: (error: MeshError) => void,
  ): () => void;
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
    throw meshError("invalid_argument", `Not a listener port: ${port}.`);
  }
  return { httpBaseUrl: `http://127.0.0.1:${port}`, wsBaseUrl: `ws://127.0.0.1:${port}` };
}

const MODES: readonly ListenerMode[] = ["refusing", "forwarding"];

function listener(value: NativeListener): MeshListener {
  if (!isInstanceId(value.instanceId) || !MODES.includes(value.mode)) {
    throw meshError("internal", "The native module described a listener this app does not read.");
  }
  // 0 is an unbound listener, not an error: one failed rebind must not hide the others.
  if (!isPort(value.port, { allowUnbound: true })) {
    throw meshError("internal", `The native module described a listener on port ${value.port}.`);
  }
  if (value.previousPort === undefined) {
    return { instanceId: value.instanceId, port: value.port, mode: value.mode };
  }
  if (!isPort(value.previousPort, { allowUnbound: false })) {
    throw meshError(
      "internal",
      `The native module described a previous port ${value.previousPort}.`,
    );
  }
  return {
    instanceId: value.instanceId,
    port: value.port,
    mode: value.mode,
    previousPort: value.previousPort,
  };
}

/** A u64 the native module sent; a malformed one is the module's fault, as a `MeshError`. */
function nativeU64(text: unknown, what: string): string {
  try {
    return parseU64(text, what);
  } catch (error) {
    throw meshError("internal", error instanceof Error ? error.message : String(error));
  }
}

function lifecycleEvent(value: NativeLifecycleEvent): LifecycleEvent {
  if (value.phase !== "background" && value.phase !== "foreground") {
    throw meshError("internal", `Unknown lifecycle phase ${JSON.stringify(value.phase)}.`);
  }
  return {
    phase: value.phase,
    epoch: nativeU64(value.epoch, "lifecycle epoch"),
    listeners: value.listeners.map(listener),
  };
}

function machineEvent(value: NativeMachineEvent): MachineEvent {
  if (value.reason !== "denied" && value.reason !== "guard_lost" && value.reason !== "unbound") {
    throw meshError("internal", `Unknown machine event ${JSON.stringify(value.reason)}.`);
  }
  return { ...listener(value), reason: value.reason };
}

function requireInstance(instanceId: string): void {
  if (!isInstanceId(instanceId)) {
    throw meshError("invalid_argument", "A paired machine is named by its 64-hex instance id.");
  }
}

function decode<T>(
  read: () => T,
  onError: ((error: MeshError) => void) | undefined,
): T | undefined {
  try {
    return read();
  } catch (error) {
    onError?.(isMeshError(error) ? error : meshError("internal", String(error)));
    return undefined;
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
      checked(instanceId, () => {
        // NaN would reach the bridge as 0 (no wait at all), so only numbers that say how long.
        if (Number.isNaN(timeoutMs)) {
          throw meshError("invalid_argument", "A readiness wait needs a timeout in milliseconds.");
        }
        return native.waitReady(instanceId, Math.max(0, Math.min(60_000, Math.trunc(timeoutMs))));
      }),
    exchange: (instanceId, request) =>
      checked(instanceId, () =>
        native.exchange(
          instanceId,
          request.method,
          request.path,
          "body" in request && request.body !== undefined ? request.body : null,
        ),
      ),
    onMachineChanged(handler, onError) {
      const subscription = native.addListener("machineChanged", (event: NativeMachineEvent) => {
        // Never throws into the native emitter: a malformed event goes to onError.
        const decoded = decode(() => machineEvent(event), onError);
        if (decoded !== undefined) handler(decoded);
      });
      return () => subscription.remove();
    },
    onLifecycle(handler, onError) {
      const subscription = native.addListener("lifecycle", (event: NativeLifecycleEvent) => {
        const decoded = decode(() => lifecycleEvent(event), onError);
        if (decoded !== undefined) handler(decoded);
      });
      return () => subscription.remove();
    },
  };
}
