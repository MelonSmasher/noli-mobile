/**
 * What the native module (`NoliMeshModule.swift`, `NoliMeshModule.kt`)
 * hands JavaScript, as plain data. Kept apart from `native.ts` so the
 * logic and its tests never load the native module.
 */

export interface NativeStartInfo {
  /** `noli_mesh_abi_version()` of the linked library. */
  readonly abiVersion: number;
  /** Successful `noli_mesh_open` calls in this process; 1 once started. */
  readonly opens: number;
  /** Whether this call opened the node (false when it was already open). */
  readonly opened: boolean;
  /**
   * Whether the linked Mesh Core has `noli_mesh_dial_forwarded`
   * (mobile_c_abi 2). Without it no listener can forward.
   */
  readonly forwardedDial: boolean;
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
  /** The device network as the platform last reported it. */
  readonly network: NetworkAvailability;
  /** Open file descriptors in the process. */
  readonly openFds: number;
  /** Module instances created in this process (one per JavaScript runtime). */
  readonly moduleInstances: number;
  /** Module instances not yet destroyed: 1 once a reload's old runtime is gone. */
  readonly liveModules: number;
  /** Loopback listeners bound, and how many of them forward. */
  readonly listeners: number;
  readonly forwarding: number;
  /** The transport's epoch: it moves at every background and foreground. Decimal u64. */
  readonly epoch: string;
}

/** What a listener does with an accepted connection. */
export type ListenerMode = "refusing" | "forwarding";

/** One paired machine's loopback listener on 127.0.0.1. */
export interface NativeListener {
  readonly instanceId: string;
  /** 0 while unbound (a rebind found no port). */
  readonly port: number;
  readonly mode: ListenerMode;
  /**
   * In a `foreground` event, the port before the rebind when it moved; in an
   * `unbound` event, the port the failed listener had. Never 0.
   */
  readonly previousPort?: number;
}

/**
 * A listener that stopped forwarding on its own: `denied` (the machine
 * refused this phone), `guard_lost` (a session answer came back without the
 * forwarded guard), or `unbound` (iOS: the listener failed while bound; it
 * refuses on port 0 until bound again, and `previousPort` is the port it had).
 */
export interface NativeMachineEvent extends NativeListener {
  readonly reason: "denied" | "guard_lost" | "unbound";
}

/**
 * `background`: every listener refuses and its connections closed; work in
 * flight is abandoned. `foreground`: the node resumed and every listener was
 * bound again (iOS) and still refuses; each machine needs a fresh session.
 */
export interface NativeLifecycleEvent {
  readonly phase: "background" | "foreground";
  /** Decimal u64; it moves at every background and foreground. */
  readonly epoch: string;
  readonly listeners: readonly NativeListener[];
}

export interface NativeExchangeResponse {
  readonly status: number;
  readonly body: string;
}

export interface NoliMeshNativeModule {
  start(): Promise<NativeStartInfo>;
  enable(): Promise<void>;
  login(): Promise<void>;
  disconnect(): Promise<void>;
  /** Resolves with the first snapshot newer than `afterSeq` ("0" for the current one). */
  nextStatus(afterSeq: string): Promise<NativeStatusSnapshot>;
  diagnostics(): Promise<NativeDiagnostics>;

  // Mesh Core pairing (C ABI). JSON as in noli_mesh.h status `pairings`.
  discover(): Promise<void>;
  pairStart(peerId: string): Promise<string>;
  pairConfirm(requestId: string): Promise<void>;
  pairCancel(requestId: string): Promise<void>;

  // Node lifecycle (C ABI). Results are status only.
  forget(instanceId: string): Promise<void>;
  reset(): Promise<void>;
  acknowledgeStateReset(): Promise<void>;
  /** `noli_mesh_status` read now (JSON), not the last published snapshot. */
  status(): Promise<string>;
  discardProtectedState(): Promise<void>;

  // Loopback listeners, one per paired machine, bound once per process.
  bindListener(instanceId: string): Promise<NativeListener>;
  setForwarding(instanceId: string, forwarding: boolean): Promise<NativeListener>;
  listeners(): Promise<NativeListener[]>;
  lifecycle(): Promise<NativeLifecycleEvent>;
  waitReady(instanceId: string, timeoutMs: number): Promise<void>;
  exchange(
    instanceId: string,
    method: string,
    path: string,
    body: string | null,
  ): Promise<NativeExchangeResponse>;

  addListener(event: "networkChanged", listener: () => void): { remove(): void };
  addListener(
    event: "machineChanged",
    listener: (event: NativeMachineEvent) => void,
  ): { remove(): void };
  addListener(
    event: "lifecycle",
    listener: (event: NativeLifecycleEvent) => void,
  ): { remove(): void };
}
