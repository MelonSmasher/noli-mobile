import type {
  ConnectionState,
  ConnectStage,
  ServerInfo,
  StreamEvent,
  StreamRequest,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
  UiError,
} from "@melonsmasher/noli-contracts";

import { decodeMobile } from "./dialect";
import { MeshError, toMeshError } from "./errors";
import type { NoliRuntimeNativeModule } from "./native";
import { compareU64, parseU64 } from "./status";

/**
 * The Rust client facade (noli-client-mobile) as JavaScript sees it.
 * It speaks the mobile dialect of the Noli client schema: every 64-bit
 * integer (revisions, stream ids, batch numbers, cursors, timestamps) is a
 * decimal string, never an IEEE-754 number. Protocol identifiers the
 * runtime itself tracks (machine revisions, stream ids, batch numbers,
 * checkpoints, operations) stay strings here; command results and stream
 * events are decoded into the contracts package's types (`decodeMobile`).
 */

/** A facade failure: the UiError the facade returned, kept verbatim. */
export class ClientError extends MeshError {
  constructor(
    readonly error: Pick<UiError, "class" | "code" | "message">,
    readonly json: string,
  ) {
    super("client_error", `${error.code}: ${error.message}`);
    this.name = "ClientError";
  }
}

function fail(what: string): never {
  throw new TypeError(`Client value: ${what}`);
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") fail(`${what} is not a string`);
  return value;
}

function parse(json: string, what: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    fail(`${what} is not JSON`);
  }
}

/** Converts a native rejection; a facade UiError becomes a ClientError. */
export function toClientError(error: unknown): MeshError {
  const mesh = toMeshError(error);
  if (mesh.code !== "client_error") return mesh;
  try {
    const value = object(parse(mesh.message, "error"), "error");
    const ui = {
      class: text(value.class, "error.class") as UiError["class"],
      code: text(value.code, "error.code"),
      message: text(value.message, "error.message"),
    };
    return new ClientError(ui, mesh.message);
  } catch {
    return mesh;
  }
}

export type MachineConnection =
  | {
      readonly state: "connecting";
      /** 1 for the first try after a (re)start, then counting failures. */
      readonly attempt: number;
      /** Where the attempt is (starting the server, mesh, handshake, …). */
      readonly stage: ConnectStage;
    }
  | {
      readonly state: "connected";
      readonly method: string;
      /** `ServerDescriptor.server_id`: the server state answering; journal positions belong to it. */
      readonly serverId: string;
      /**
       * `SessionGrant.session_id`: the server's grant for this one connection.
       * A reconnect gets a new one, even to the same server.
       */
      readonly sessionId: string;
      /** What the server granted of this build's features. */
      readonly features: readonly string[];
    }
  | {
      readonly state: "reconnecting";
      /** Failed attempts so far. */
      readonly attempt: number;
      readonly code: string;
      readonly reason: string;
      readonly retryInMs: number;
    }
  | { readonly state: "failed"; readonly code: string; readonly reason: string };

export interface MachineSummary {
  readonly id: string;
  readonly label: string;
  readonly connection: MachineConnection;
}

export interface MachinesSnapshot {
  /** u64 as a decimal string. */
  readonly revision: string;
  readonly machines: readonly MachineSummary[];
}

const CONNECT_STAGES: ReadonlySet<ConnectStage> = new Set([
  "starting_server",
  "upgrading_database",
  "waiting_for_previous_server",
  "mesh",
  "handshake",
]);

function stage(value: unknown): ConnectStage {
  if (typeof value !== "string" || !CONNECT_STAGES.has(value as ConnectStage)) {
    fail(`connect stage ${JSON.stringify(value)}`);
  }
  return value as ConnectStage;
}

function connection(value: unknown): MachineConnection {
  const state = object(value, "machine state");
  switch (state.state as ConnectionState["state"]) {
    case "connecting":
      return { state: "connecting", attempt: Number(state.attempt), stage: stage(state.stage) };
    case "connected": {
      const session = object(state.session, "session");
      const server = object(state.server, "server");
      const features = Array.isArray(state.features) ? state.features : [];
      return {
        state: "connected",
        method: text(session.method, "session.method"),
        sessionId: text(session.session_id, "session.session_id"),
        serverId: text(server.server_id, "server.server_id"),
        features: features.filter((feature): feature is string => typeof feature === "string"),
      };
    }
    case "reconnecting":
      return {
        state: "reconnecting",
        attempt: Number(state.attempt),
        code: text(state.code, "code"),
        reason: text(state.reason, "reason"),
        retryInMs: Number(state.retry_in_ms),
      };
    case "failed":
      return {
        state: "failed",
        code: text(state.code, "code"),
        reason: text(state.reason, "reason"),
      };
    default:
      fail(`machine state ${JSON.stringify(state.state)}`);
  }
}

export function parseMachines(json: string): MachinesSnapshot {
  const value = object(parse(json, "machines"), "machines");
  const list = value.machines;
  if (!Array.isArray(list)) fail("machines.machines is not an array");
  return {
    revision: parseU64(value.revision, "machines.revision"),
    machines: list.map((entry, index) => {
      const view = object(entry, `machines[${index}]`);
      const machine = object(view.machine, `machines[${index}].machine`);
      return {
        id: text(machine.id, "machine.id"),
        label: text(machine.label, "machine.label"),
        connection: connection(view.state),
      };
    }),
  };
}

/** What the app shows of `server.info`. */
export type ServerSummary = Pick<
  ServerInfo,
  "hostname" | "os" | "arch" | "server_version" | "server_id"
>;

export type InboxThread = Pick<ThreadSummary, "id" | "title" | "needs_attention" | "unread">;

/**
 * A durable stream's resume point (`StreamCheckpoint`), exactly as the
 * facade sent it: hand it back unchanged as `from`.
 */
export interface StreamCheckpoint {
  readonly server_id: string;
  /** u64 cursor as a decimal string. */
  readonly after: string;
}

/** A call (`ClientCall`): the command and the revision the UI last saw of its target. */
export interface ClientCall {
  readonly command: UiCommand;
  /** `conflict/revision.stale` if the target moved past it. */
  readonly expected?: number | string | null;
}

/** Why an operation's outcome can't be settled (`Uncertainty`, mobile schema only). */
export type Uncertainty =
  | { readonly kind: "not_received" }
  | { readonly kind: "result_expired"; readonly succeeded: boolean }
  | { readonly kind: "server_changed"; readonly server_id: string };

/** What became of an admitted operation (`OperationStatus`, mobile schema only). */
export type OperationStatus =
  | { readonly state: "running" }
  | { readonly state: "succeeded"; readonly result: UiCommandResult }
  | { readonly state: "failed"; readonly error: UiError }
  | { readonly state: "uncertain"; readonly reason: Uncertainty };

/**
 * An admitted mutation (`Operation`), before anything is sent: its command
 * id, machine, server, command name and target. `json` is the facade's
 * exact text, which `dispatch` and `operationStatus` take back.
 */
export interface AdmittedOperation {
  readonly commandId: string;
  readonly machineId: string;
  readonly serverId: string;
  readonly command: string;
  readonly target: Readonly<Record<string, string>>;
  readonly json: string;
}

export function parseOperation(json: string): AdmittedOperation {
  const value = object(parse(json, "operation"), "operation");
  const target = object(value.target, "operation.target");
  const ids: Record<string, string> = {};
  for (const [key, id] of Object.entries(target)) ids[key] = text(id, `operation.target.${key}`);
  return {
    commandId: text(value.command_id, "operation.command_id"),
    machineId: text(value.machine_id, "operation.machine_id"),
    serverId: text(value.server_id, "operation.server_id"),
    command: text(value.command, "operation.command"),
    target: ids,
    json,
  };
}

/** One envelope of an open stream, its event decoded. */
export interface StreamEnvelope {
  readonly machineId: string;
  readonly streamId: string;
  readonly event: StreamEvent;
  /** For a durable stream's `items`: where it resumes once this envelope is committed. */
  readonly checkpoint: StreamCheckpoint | null;
}

export interface OpenStreamOptions {
  /** A committed checkpoint a durable stream (shell, thread, terminal) resumes after. */
  readonly from?: StreamCheckpoint | null;
  /**
   * Receives the stream's envelopes in order. The batch holding an envelope
   * is acknowledged only once every handler called for it has returned and
   * every promise one returned has settled: return the commit's promise to
   * hold the acknowledgement until the envelope is durable.
   */
  readonly onEnvelope: (envelope: StreamEnvelope) => void | Promise<void>;
  /** The client stopped or this runtime's consumer went away: no more envelopes. */
  readonly onStopped?: (error: MeshError) => void;
}

export interface StreamHandle {
  readonly machineId: string;
  readonly streamId: string;
  /** Closes the stream; envelopes already delivered stay delivered. Idempotent. */
  close(): Promise<void>;
}

/**
 * Every stream this JavaScript runtime opens, behind its one facade
 * consumer: one `nextBatch` loop routes each batch's envelopes to their
 * streams and acknowledges the batch only after every handler is done.
 */
export interface StreamRouter {
  open(
    machineId: string,
    request: StreamRequest,
    options: OpenStreamOptions,
  ): Promise<StreamHandle>;
  /** Open streams (diagnostics, tests). */
  readonly size: number;
}

export interface FacadeClient {
  /**
   * Follows the machine snapshots. One `nextMachines` call is outstanding per
   * JavaScript runtime however many screens subscribe; it runs while anyone is.
   */
  subscribeMachines(listener: (snapshot: MachinesSnapshot) => void): () => void;
  latestMachines(): MachinesSnapshot | null;
  machines(): Promise<MachinesSnapshot>;
  /** Resolves with the first snapshot after `after`, or null once the client stopped. */
  nextMachines(after: string): Promise<MachinesSnapshot | null>;
  /** The user's retry: skips a backoff wait or leaves any `failed`, a revoked or denied one too. */
  reconnect(machineId: string): Promise<void>;
  /**
   * An automatic wakeup (foreground, network change, node online): the
   * client retries the machine only if it waits on its backoff or for the
   * node, coalesces wakes during an attempt, and never redials a failure
   * only `reconnect` ends. Call it for every machine; the client decides.
   */
  wake(machineId: string): Promise<void>;
  /**
   * Runs one command and returns its decoded result. A mutation sent this
   * way keeps its command id only inside this process; one the app must
   * account for after it is killed goes through `admit` and `dispatch`.
   */
  call(machineId: string, call: ClientCall): Promise<UiCommandResult>;
  /** Admits a mutation without sending it: persist it, then `dispatch`. */
  admit(machineId: string, call: ClientCall): Promise<AdmittedOperation>;
  /** Sends an admitted operation with its exact call; resolves lost results itself. */
  dispatch(operation: AdmittedOperation, call: ClientCall): Promise<UiCommandResult>;
  /** What became of a stored operation, from its server's receipt; never sends it. */
  operationStatus(operation: AdmittedOperation | string): Promise<OperationStatus>;
  readonly streams: StreamRouter;
  serverInfo(machineId: string): Promise<ServerSummary>;
  /** Opens the machine's shell stream, waits for its first snapshot and closes it: one read of the inbox. */
  readInbox(machineId: string): Promise<readonly InboxThread[]>;
  discover(): Promise<void>;
  pairStart(peerId: string): Promise<{ readonly requestId: string; readonly code: string }>;
  pairConfirm(requestId: string): Promise<void>;
  pairCancel(requestId: string): Promise<void>;
}

/** Envelopes read while waiting for a one-off inbox snapshot. */
const INBOX_ENVELOPES = 32;
/** Pause before asking again after a failed `nextBatch` (not started yet, transient). */
const RETRY_MS = 1000;

function parseCheckpoint(value: unknown): StreamCheckpoint | null {
  if (value === undefined || value === null) return null;
  const checkpoint = object(value, "checkpoint");
  return {
    server_id: text(checkpoint.server_id, "checkpoint.server_id"),
    after: parseU64(checkpoint.after, "checkpoint.after"),
  };
}

interface Route {
  readonly options: OpenStreamOptions;
  closed: boolean;
}

function createRouter(native: NoliRuntimeNativeModule): StreamRouter {
  const routes = new Map<string, Route>();
  /** Opens not yet answered: a batch may carry their first envelopes before the id is known. */
  const opening = new Set<Promise<unknown>>();
  let applied = "0";
  let pumping = false;

  const routeKey = (machineId: string, streamId: string) => `${machineId}\u0000${streamId}`;

  async function deliver(json: string): Promise<string> {
    const batch = object(parse(json, "batch"), "batch");
    const seq = parseU64(batch.seq, "batch.seq");
    const envelopes = batch.envelopes;
    if (!Array.isArray(envelopes)) fail("batch.envelopes is not an array");
    const raw = envelopes.map((entry) => object(entry, "envelope"));
    if (
      opening.size > 0 &&
      raw.some(
        (envelope) =>
          !routes.has(routeKey(String(envelope.machine_id), String(envelope.stream_id))),
      )
    ) {
      // Wait for opens in flight: an envelope of a stream whose id hasn't
      // reached JavaScript yet belongs to it; one still unknown afterwards
      // belongs to a closed stream and is dropped.
      await Promise.allSettled([...opening]);
    }
    const pending: {
      key: string;
      route: Route;
      machineId: string;
      streamId: string;
      work: Promise<void>;
    }[] = [];
    const failed = new Map<
      string,
      { route: Route; machineId: string; streamId: string; error: unknown }
    >();
    for (const envelope of raw) {
      const machineId = text(envelope.machine_id, "envelope.machine_id");
      const streamId = parseU64(envelope.stream_id, "envelope.stream_id");
      const key = routeKey(machineId, streamId);
      const route = routes.get(key);
      if (!route || route.closed || failed.has(key)) continue;
      const event = decodeMobile<StreamEvent>("StreamEvent", envelope.event);
      const checkpoint = parseCheckpoint(envelope.checkpoint);
      if (event.kind === "ended") routes.delete(key);
      try {
        const work = route.options.onEnvelope({ machineId, streamId, event, checkpoint });
        if (work) pending.push({ key, route, machineId, streamId, work });
      } catch (error) {
        failed.set(key, { route, machineId, streamId, error });
      }
    }
    // The acknowledgement waits for every commit. A stream whose work
    // failed (its items and checkpoint are not durable) is closed before
    // the batch is acknowledged: the facade then holds nothing of it, and
    // its owner reopens it from the last committed checkpoint, so the
    // server sends again whatever was not committed.
    const results = await Promise.allSettled(pending.map((entry) => entry.work));
    results.forEach((result, index) => {
      const entry = pending[index]!;
      if (result.status === "rejected" && !failed.has(entry.key)) {
        failed.set(entry.key, { ...entry, error: result.reason });
      }
    });
    for (const [key, { route, machineId, streamId, error }] of failed) {
      route.closed = true;
      if (routes.get(key) === route) routes.delete(key);
      await native.closeStream(machineId, streamId).catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      route.options.onStopped?.(
        new MeshError("storage", `Stream ${streamId} work failed: ${reason}`),
      );
    }
    return seq;
  }

  function stopAll(error: MeshError): void {
    const stopped = [...routes.values()];
    routes.clear();
    for (const route of stopped) {
      route.closed = true;
      route.options.onStopped?.(error);
    }
  }

  async function pump(): Promise<void> {
    pumping = true;
    try {
      while (routes.size > 0 || opening.size > 0) {
        let json: string | null;
        try {
          json = await native.nextBatch(applied);
        } catch (error) {
          const failure = toClientError(error);
          if (failure.code === "cancelled") {
            stopAll(failure);
            return;
          }
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, RETRY_MS);
          await promise;
          continue;
        }
        if (json === null) {
          // The consumer is gone (client stopped): a new one starts at 0.
          applied = "0";
          stopAll(new MeshError("cancelled", "The Noli client stopped."));
          return;
        }
        const seq = await deliver(json);
        // Acknowledged by the next ask; never go back.
        if (compareU64(seq, applied) > 0) applied = seq;
      }
    } finally {
      pumping = false;
    }
  }

  return {
    get size() {
      return routes.size;
    },
    async open(machineId, request, options) {
      const route: Route = { options, closed: false };
      // The route is registered as soon as the id arrives, before a batch
      // held for this open (see `deliver`) is handed out.
      const registered = native
        .openStream(
          machineId,
          JSON.stringify(request),
          options.from ? JSON.stringify(options.from) : null,
        )
        .then(
          (id) => {
            const streamId = parseU64(id, "stream id");
            routes.set(routeKey(machineId, streamId), route);
            return streamId;
          },
          (error: unknown) => {
            throw toClientError(error);
          },
        );
      opening.add(registered);
      if (!pumping) void pump();
      let streamId: string;
      try {
        streamId = await registered;
      } finally {
        opening.delete(registered);
      }
      const key = routeKey(machineId, streamId);
      if (!pumping) void pump();
      return {
        machineId,
        streamId,
        close: async () => {
          if (route.closed) return;
          route.closed = true;
          if (routes.get(key) === route) routes.delete(key);
          try {
            await native.closeStream(machineId, streamId);
          } catch (error) {
            throw toClientError(error);
          }
        },
      };
    },
  };
}

export function createFacadeClient(native: NoliRuntimeNativeModule): FacadeClient {
  const command = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw toClientError(error);
    }
  };
  const listeners = new Set<(snapshot: MachinesSnapshot) => void>();
  let latest: MachinesSnapshot | null = null;
  let polling = false;
  const streams = createRouter(native);

  const deliver = (snapshot: MachinesSnapshot) => {
    if (latest !== null && compareU64(snapshot.revision, latest.revision) <= 0) return;
    latest = snapshot;
    for (const listener of listeners) listener(snapshot);
  };

  async function poll(): Promise<void> {
    polling = true;
    try {
      while (listeners.size > 0) {
        try {
          if (latest === null) deliver(parseMachines(await native.machines()));
          const json = await native.nextMachines(latest?.revision ?? "0");
          if (json === null) return;
          deliver(parseMachines(json));
        } catch {
          // Not started yet, cancelled, or a malformed snapshot: pause, then ask again.
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, RETRY_MS);
          await promise;
        }
      }
    } finally {
      polling = false;
    }
  }

  const result = (json: string) =>
    decodeMobile<UiCommandResult>("UiCommandResult", parse(json, "result"));

  const callJson = (call: ClientCall) =>
    JSON.stringify({ command: call.command, expected: call.expected ?? null });

  return {
    subscribeMachines(listener) {
      listeners.add(listener);
      if (latest !== null) listener(latest);
      if (!polling) void poll();
      return () => {
        listeners.delete(listener);
      };
    },
    latestMachines: () => latest,
    machines: async () => parseMachines(await command(() => native.machines())),
    nextMachines: async (after) => {
      const json = await command(() => native.nextMachines(parseU64(after, "after")));
      return json === null ? null : parseMachines(json);
    },
    reconnect: (machineId) => command(() => native.reconnect(machineId)),
    wake: (machineId) => command(() => native.wake(machineId)),
    call: async (machineId, call) =>
      result(await command(() => native.call(machineId, callJson(call)))),
    admit: async (machineId, call) =>
      parseOperation(await command(() => native.admit(machineId, callJson(call)))),
    dispatch: async (operation, call) =>
      result(await command(() => native.dispatch(operation.json, callJson(call)))),
    operationStatus: async (operation) => {
      const json = typeof operation === "string" ? operation : operation.json;
      const status = await command(() => native.operationStatus(json));
      return decodeMobile<OperationStatus>("OperationStatus", parse(status, "operation_status"));
    },
    streams,
    serverInfo: async (machineId) => {
      const value = await command(() =>
        native.call(
          machineId,
          JSON.stringify({ command: { command: "server.info" }, expected: null }),
        ),
      );
      const info = object(parse(value, "result"), "result");
      if (info.command !== "server.info") fail(`result for ${JSON.stringify(info.command)}`);
      const body = object(info.result, "server.info result");
      return {
        hostname: text(body.hostname, "hostname"),
        os: text(body.os, "os"),
        arch: text(body.arch, "arch"),
        server_version: text(body.server_version, "server_version"),
        server_id: text(body.server_id, "server_id"),
      };
    },
    readInbox: async (machineId) => {
      const { promise, resolve, reject } = Promise.withResolvers<readonly InboxThread[]>();
      let seen = 0;
      const handle = await streams.open(
        machineId,
        { stream: "shell", after: null },
        {
          onEnvelope: ({ event }) => {
            if (event.kind === "interrupted") {
              reject(new MeshError("unavailable", `The shell stream interrupted: ${event.reason}`));
              return;
            }
            if (event.kind === "ended") {
              reject(new MeshError("unavailable", "The shell stream ended."));
              return;
            }
            for (const wrapped of event.items) {
              if (wrapped.stream !== "shell" || wrapped.item.type !== "snapshot") continue;
              resolve(
                wrapped.item.threads.map((thread) => ({
                  id: thread.id,
                  title: thread.title,
                  needs_attention: thread.needs_attention === true,
                  unread: thread.unread === true,
                })),
              );
              return;
            }
            if (++seen >= INBOX_ENVELOPES) {
              reject(new MeshError("unavailable", "The shell stream sent no snapshot."));
            }
          },
          onStopped: reject,
        },
      );
      try {
        return await promise;
      } finally {
        await handle.close().catch(() => undefined);
      }
    },
    discover: () => command(() => native.discover()),
    pairStart: async (peerId) => {
      const pairing = object(
        parse(await command(() => native.pairStart(peerId)), "pairing"),
        "pairing",
      );
      return {
        requestId: text(pairing.request_id, "request_id"),
        code: text(pairing.code, "code"),
      };
    },
    pairConfirm: (requestId) => command(() => native.pairConfirm(requestId)),
    pairCancel: (requestId) => command(() => native.pairCancel(requestId)),
  };
}
