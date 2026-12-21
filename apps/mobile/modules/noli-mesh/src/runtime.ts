import { MeshError, meshError, meshCall, toMeshError } from "./errors";
import { type NodeStatus, type StatusSnapshot, compareU64, parseStatus, parseU64 } from "./status";
import type { NativeDiagnostics, NativeStartInfo, NoliMeshNativeModule } from "./types";

export type StatusListener = (snapshot: StatusSnapshot) => void;
export type ErrorListener = (error: MeshError) => void;

/** This JavaScript runtime's view of the process's Mesh Core node. */
export interface RuntimeClient {
  /** Opens the process's node once; later calls (and reloads) return the same node. */
  start(): Promise<NativeStartInfo>;
  enable(): Promise<void>;
  login(): Promise<void>;
  disconnect(): Promise<void>;
  /** Probes the tailnet for Noli machines once; results appear in status `peers`. */
  discover(): Promise<void>;
  /** Starts outgoing pairing with a discovered peer; resolves the pairing as in status `pairings`. */
  pairStart(peerId: string): Promise<string>;
  /** Confirms an `approved` pairing once the user compared the code on both devices. */
  pairConfirm(requestId: string): Promise<void>;
  pairCancel(requestId: string): Promise<void>;
  /**
   * Forgets a paired machine: removes this phone's pin and closes its
   * streams. The machine keeps its grant until it is revoked there.
   */
  forget(instanceId: string): Promise<void>;
  /**
   * Log out and reset: a new identity under a new key, every pairing and the
   * tailnet enrolment removed, a bounded best-effort Tailscale logout. Fails
   * `key_locked` with nothing changed, or `reset_incomplete` after the commit
   * when the old key could not be deleted (retry, or the next start finishes it).
   */
  reset(): Promise<void>;
  /**
   * The node's status read now, not the newest streamed snapshot: after a
   * command settles (also when it rejected), this is what it changed.
   */
  status(): Promise<NodeStatus>;
  /** Clears status `state_reset` once the user was told about the new identity. */
  acknowledgeStateReset(): Promise<void>;
  /**
   * Recovery for a `start` that failed `state_unreadable`: deletes this app's
   * mesh state and platform keys; the next `start` creates a new identity.
   * Fails `busy` while the node is open.
   */
  discardProtectedState(): Promise<void>;
  diagnostics(): Promise<NativeDiagnostics>;
  /** The newest snapshot this JavaScript runtime has, if any. */
  latest(): StatusSnapshot | null;
  /**
   * Follows the status stream. One long poll per JavaScript runtime serves
   * every subscriber; it runs while anyone is subscribed.
   */
  subscribe(listener: StatusListener, onError?: ErrorListener): () => void;
}

export interface ClientOptions {
  /** Wait before polling again after an unexpected failure. */
  readonly retryMs?: number;
}

export type RuntimeNative = Pick<
  NoliMeshNativeModule,
  | "start"
  | "enable"
  | "login"
  | "disconnect"
  | "discover"
  | "pairStart"
  | "pairConfirm"
  | "pairCancel"
  | "forget"
  | "reset"
  | "acknowledgeStateReset"
  | "status"
  | "discardProtectedState"
  | "diagnostics"
  | "nextStatus"
>;

const INSTANCE_ID = /^[0-9a-f]{64}$/;

/** A paired machine is named by its 64-hex instance id, never by a name. */
export function isInstanceId(value: string): boolean {
  return INSTANCE_ID.test(value);
}

/**
 * The JavaScript side of the node. Status arrives by pull: one
 * `nextStatus(seq)` call is outstanding at a time and resolves with the
 * newest snapshot, so a busy JavaScript thread never accumulates a backlog.
 * Snapshot numbers stay decimal strings.
 */
export function createRuntimeClient(
  native: RuntimeNative,
  options: ClientOptions = {},
): RuntimeClient {
  const retryMs = options.retryMs ?? 1000;
  const listeners = new Set<StatusListener>();
  const errorListeners = new Set<ErrorListener>();
  let latest: StatusSnapshot | null = null;
  let polling = false;
  /** Counts the starts that succeeded: a `not_started` asked before the latest one is stale. */
  let starts = 0;
  /** Counts the starts that opened a node: a snapshot asked of an earlier node is stale. */
  let opens = 0;

  /**
   * Calls each subscriber on its own: one that throws stops neither the stream nor the others, and
   * its error is rethrown on its own, outside the loop.
   */
  function notify<T>(targets: Iterable<(value: T) => void>, value: T): void {
    // A copy: one that subscribes another meanwhile does not call it with this value.
    for (const target of Array.from(targets)) {
      try {
        target(value);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }

  async function poll(): Promise<void> {
    polling = true;
    try {
      while (listeners.size > 0) {
        let snapshot: StatusSnapshot;
        const startsBefore = starts;
        const opensBefore = opens;
        try {
          const raw = await native.nextStatus(latest?.seq ?? "0");
          const seq = parseU64(raw.seq, "status seq");
          snapshot = { seq, status: parseStatus(raw.json) };
        } catch (error) {
          const meshError = toMeshError(error);
          // Not started yet, or the node closed: stop until a new subscriber (or start) asks again,
          // unless a start succeeded while this call was out, which makes the error stale and
          // not worth reporting. Anything else is reported and retried after a pause.
          if (meshError.code === "not_started" || meshError.code === "handle") {
            if (starts !== startsBefore) continue;
            // The closed node's status is no longer so, and its cursor would hide the next node's.
            latest = null;
            notify(errorListeners, meshError);
            return;
          }
          notify(errorListeners, meshError);
          await new Promise((resolve) => setTimeout(resolve, retryMs));
          continue;
        }
        // The node it was asked of has been replaced: asked again, of the new one, from its start.
        if (opens !== opensBefore) continue;
        if (latest !== null && compareU64(snapshot.seq, latest.seq) <= 0) continue;
        latest = snapshot;
        notify(listeners, snapshot);
      }
    } finally {
      polling = false;
    }
  }

  return {
    start: async () => {
      const info = await meshCall(() => native.start());
      // A node opened again numbers its status from the start: the old cursor would hide it.
      if (info.opened) {
        latest = null;
        opens += 1;
      }
      starts += 1;
      if (listeners.size > 0 && !polling) void poll();
      return info;
    },
    enable: () => meshCall(() => native.enable()),
    login: () => meshCall(() => native.login()),
    disconnect: () => meshCall(() => native.disconnect()),
    discover: () => meshCall(() => native.discover()),
    pairStart: (peerId) => meshCall(() => native.pairStart(peerId)),
    pairConfirm: (requestId) => meshCall(() => native.pairConfirm(requestId)),
    pairCancel: (requestId) => meshCall(() => native.pairCancel(requestId)),
    forget: (instanceId) => {
      if (!isInstanceId(instanceId)) {
        return Promise.reject(
          meshError("invalid_argument", "A machine is forgotten by its 64-hex instance id."),
        );
      }
      return meshCall(() => native.forget(instanceId));
    },
    reset: () => meshCall(() => native.reset()),
    acknowledgeStateReset: () => meshCall(() => native.acknowledgeStateReset()),
    status: async () => parseStatus(await meshCall(() => native.status())),
    discardProtectedState: () => meshCall(() => native.discardProtectedState()),
    diagnostics: () => meshCall(() => native.diagnostics()),
    latest: () => latest,
    subscribe(listener, onError) {
      listeners.add(listener);
      if (onError) errorListeners.add(onError);
      if (latest !== null) listener(latest);
      if (!polling) void poll();
      return () => {
        listeners.delete(listener);
        if (onError) errorListeners.delete(onError);
      };
    },
  };
}
