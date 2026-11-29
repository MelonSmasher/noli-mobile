import { requireNativeModule } from "expo";

/**
 * The native module both platforms implement (`NoliRuntimeModule.swift`,
 * `NoliRuntimeModule.kt`). It is a view onto one process-wide runtime owner:
 * a JavaScript reload creates a new module instance against the same node.
 *
 * Every function is asynchronous and runs its Mesh Core call on a native
 * worker, never on the UI or JavaScript thread. Nothing here carries key,
 * identity or token material: the key protector, the node handle and every
 * descriptor stay native.
 */
export interface NativeRuntimeInfo {
  /** `noli_mesh_abi_version()` of the linked library. */
  readonly abiVersion: number;
  /** Successful `noli_mesh_open` calls in this process; 1 once started. */
  readonly opens: number;
  /** Whether this call opened the node (false when it was already open). */
  readonly opened: boolean;
}

export interface NativeStatusSnapshot {
  /** u64 snapshot number as a decimal string. */
  readonly seq: string;
  /** `noli_mesh_status` JSON. */
  readonly json: string;
}

export type NetworkAvailability = "available" | "unavailable" | "unknown";

export interface NativeDiagnostics {
  readonly opens: number;
  /** Whether a node handle is held. */
  readonly open: boolean;
  /** Pending `nextStatus` calls across every module instance. */
  readonly waiters: number;
  /** The newest status snapshot number seen, decimal u64. */
  readonly statusSeq: string;
  /** "foreground", "background" or "suspending". */
  readonly lifecycle: string;
  /** `noli_mesh_set_network` calls that succeeded. */
  readonly networkReports: number;
  /** The last refused or failed network report, if any. */
  readonly lastNetworkError: string | null;
  /** The device network as the platform last reported it; "unknown" before the node opened. */
  readonly network: NetworkAvailability;
  /** Open file descriptors in the process. */
  readonly openFds: number;
  /** Module instances created in this process (one per JavaScript runtime). */
  readonly moduleInstances: number;
  /** Module instances not yet destroyed: 1 once a reload's old runtime is gone. */
  readonly liveModules: number;
  /** Whether the Rust client facade is running. */
  readonly client: boolean;
  /** Facade consumers (JavaScript runtimes reading streams) attached. */
  readonly consumers: number;
}

export interface NoliRuntimeNativeModule {
  start(): Promise<NativeRuntimeInfo>;
  enable(): Promise<void>;
  login(): Promise<void>;
  disconnect(): Promise<void>;
  /** Resolves with the first snapshot newer than `afterSeq` ("0" for the current one). */
  nextStatus(afterSeq: string): Promise<NativeStatusSnapshot>;
  diagnostics(): Promise<NativeDiagnostics>;
  /**
   * `networkChanged`: the platform reported a device network change (a new
   * default network, an interface up or down) and the runtime passed it to
   * the node. Sent to every JavaScript runtime's module.
   */
  addListener(event: "networkChanged", listener: () => void): { remove(): void };

  // Mesh Core pairing (C ABI). JSON as in noli_mesh.h status `pairings`.
  discover(): Promise<void>;
  pairStart(peerId: string): Promise<string>;
  pairConfirm(requestId: string): Promise<void>;
  pairCancel(requestId: string): Promise<void>;

  // Node lifecycle (C ABI). Results are status only; keys and protected
  // state never cross to JavaScript.
  /** `noli_mesh_forget`: removes a paired server's pin and closes its streams. */
  forget(instanceId: string): Promise<void>;
  /** `noli_mesh_reset`: log out and reset (new identity, no pairings or enrolment). */
  reset(): Promise<void>;
  acknowledgeStateReset(): Promise<void>;
  /** `noli_mesh_status` read now (JSON), not the last published snapshot. */
  status(): Promise<string>;
  /** `noli_mesh_discard_protected_state`; `busy` while the node is open. */
  discardProtectedState(): Promise<void>;

  // The Rust client facade (noli-client-mobile). Values are mobile-dialect
  // JSON (u64 as decimal strings); failures reject with `client_error` and the
  // facade's UiError JSON as the message. Parked calls end with `cancelled`
  // when this JavaScript runtime goes away.
  machines(): Promise<string>;
  nextMachines(after: string): Promise<string | null>;
  /** The user's retry: skips a backoff wait or leaves any `failed`. */
  reconnect(machineId: string): Promise<void>;
  /** An automatic wakeup; the client retries only a machine waiting for one (`NoliClient::wake`). */
  wake(machineId: string): Promise<void>;
  call(machineId: string, call: string): Promise<string>;
  /** Admits a mutation (`call` JSON) without sending it; resolves its `operation` JSON. */
  admit(machineId: string, call: string): Promise<string>;
  /** Sends an admitted `operation` with its `call`; resolves the `result` JSON. */
  dispatch(operation: string, call: string): Promise<string>;
  /** What became of a stored `operation` (`operation_status` JSON); never sends it. */
  operationStatus(operation: string): Promise<string>;
  /** `from`: a committed `checkpoint` JSON a durable stream resumes after, or null. */
  openStream(machineId: string, request: string, from: string | null): Promise<string>;
  closeStream(machineId: string, streamId: string): Promise<void>;
  nextBatch(applied: string): Promise<string | null>;
}

export const NativeRuntime = requireNativeModule<NoliRuntimeNativeModule>("NoliRuntime");
