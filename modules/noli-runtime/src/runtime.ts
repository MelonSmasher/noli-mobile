import { MeshError, toMeshError } from "./errors";
import type { NativeDiagnostics, NativeRuntimeInfo, NoliRuntimeNativeModule } from "./native";
import { type NodeStatus, type StatusSnapshot, compareU64, parseStatus, parseU64 } from "./status";

export type StatusListener = (snapshot: StatusSnapshot) => void;
export type ErrorListener = (error: MeshError) => void;

export interface RuntimeClient {
  /** Opens the process's node once; later calls (and reloads) return the same node. */
  start(): Promise<NativeRuntimeInfo>;
  enable(): Promise<void>;
  login(): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Forgets a paired server: removes this phone's pin and closes its streams.
   * The server keeps its grant until it is revoked there.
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

/**
 * The JavaScript side of the runtime. Status arrives by pull: one
 * `nextStatus(seq)` call is outstanding at a time and resolves with the
 * newest snapshot, so a busy JavaScript thread never accumulates a backlog.
 * Snapshot numbers stay decimal strings.
 */
export type RuntimeNative = Pick<
  NoliRuntimeNativeModule,
  | "start"
  | "enable"
  | "login"
  | "disconnect"
  | "forget"
  | "reset"
  | "acknowledgeStateReset"
  | "status"
  | "discardProtectedState"
  | "diagnostics"
  | "nextStatus"
>;

export function createRuntimeClient(
  native: RuntimeNative,
  options: ClientOptions = {},
): RuntimeClient {
  const retryMs = options.retryMs ?? 1000;
  const listeners = new Set<StatusListener>();
  const errorListeners = new Set<ErrorListener>();
  let latest: StatusSnapshot | null = null;
  let polling = false;

  const command = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw toMeshError(error);
    }
  };

  async function poll(): Promise<void> {
    polling = true;
    try {
      while (listeners.size > 0) {
        let snapshot: StatusSnapshot;
        try {
          const raw = await native.nextStatus(latest?.seq ?? "0");
          const seq = parseU64(raw.seq, "status seq");
          snapshot = { seq, status: parseStatus(raw.json) };
        } catch (error) {
          const meshError = toMeshError(error);
          for (const listener of errorListeners) listener(meshError);
          // Not started yet, or the node closed: stop until a new subscriber
          // (or start) asks again. Anything else retries after a pause.
          if (meshError.code === "not_started" || meshError.code === "handle") return;
          await new Promise((resolve) => setTimeout(resolve, retryMs));
          continue;
        }
        if (latest !== null && compareU64(snapshot.seq, latest.seq) <= 0) continue;
        latest = snapshot;
        for (const listener of listeners) listener(snapshot);
      }
    } finally {
      polling = false;
    }
  }

  return {
    start: async () => {
      const info = await command(() => native.start());
      if (listeners.size > 0 && !polling) void poll();
      return info;
    },
    enable: () => command(() => native.enable()),
    login: () => command(() => native.login()),
    disconnect: () => command(() => native.disconnect()),
    forget: (instanceId) => {
      // A pin is named by its SPKI SHA-256 fingerprint, never by a name.
      if (!/^[0-9a-f]{64}$/.test(instanceId)) {
        return Promise.reject(
          new MeshError("invalid_argument", "A server is forgotten by its 64-hex instance id."),
        );
      }
      return command(() => native.forget(instanceId));
    },
    reset: () => command(() => native.reset()),
    acknowledgeStateReset: () => command(() => native.acknowledgeStateReset()),
    status: async () => parseStatus(await command(() => native.status())),
    discardProtectedState: () => command(() => native.discardProtectedState()),
    diagnostics: () => command(() => native.diagnostics()),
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
