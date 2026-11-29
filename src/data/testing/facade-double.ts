import type { ThreadItem, ShellItem } from "@melonsmasher/noli-contracts";

import type { NoliRuntimeNativeModule } from "../../../modules/noli-runtime/src/native";

/**
 * A scripted stand-in for the Rust client facade at the native boundary
 * (`NoliRuntimeNativeModule`), with the facade's delivery semantics: one
 * consumer, envelopes folded into batches, `nextBatch(applied)` drops every
 * batch up to `applied` and returns the oldest unacknowledged one (the same
 * one again when asked with the same number), durable `items` carrying
 * their checkpoint. Tests script what the server sends.
 */
export class FacadeDouble {
  serverId = "srv-1";
  readonly machineId = "mac";
  /** Every `openStream` call: the request and the checkpoint it resumed from. */
  readonly opens: { streamId: string; request: unknown; from: unknown }[] = [];
  readonly closes: string[] = [];
  /** Every acknowledgement (`applied` of a `nextBatch` call). */
  readonly acks: string[] = [];
  /** Closes and acknowledgements in the order they happened (`close:<id>`, `ack:<seq>`). */
  readonly events: string[] = [];
  readonly calls: { kind: string; payload: unknown }[] = [];
  /** Scripted results of `dispatch`/`operationStatus`: a JSON result, or an error to reject with. */
  dispatchResult: () => Promise<string> = async () => JSON.stringify({ command: "turns.send" });
  statusResult: () => Promise<string> = async () => JSON.stringify({ state: "running" });
  /** A UiError JSON every `openStream` rejects with, while set. */
  openError: string | null = null;
  /** Called on each acknowledgement with the batch number (tests inspect storage here). */
  onAck: (applied: string) => void = () => undefined;
  /** Every `reconnect` call's machine id, in order (the user's retries). */
  readonly reconnects: string[] = [];
  /** Every `wake` call's machine id, in order (automatic triggers). */
  readonly wakes: string[] = [];
  /** The machine's connection state (facade JSON); `null` is connected. */
  private connection: Record<string, unknown> | null = null;
  /** The connected session's `SessionGrant.session_id`. */
  private sessionId = "session-1";
  /** A second paired machine (`pc`), listed once it has a state. */
  private other: Record<string, unknown> | null = null;
  private revision = 1;
  private nextStream = 0;
  private seq = 0;
  private queue: unknown[] = [];
  private batches: { seq: number; envelopes: unknown[] }[] = [];
  private waiters: ((json: string | null) => void)[] = [];
  private machineWaiters: ((json: string) => void)[] = [];
  private operations = 0;

  machinesJson(): string {
    return JSON.stringify({
      revision: String(this.revision),
      machines: [
        {
          machine: { id: this.machineId, label: "Studio", transport: { kind: "mesh" } },
          state: this.connection ?? {
            state: "connected",
            server: { server_id: this.serverId },
            session: { method: "paired_key", session_id: this.sessionId },
            features: [],
          },
        },
        ...(this.other
          ? [
              {
                machine: { id: "pc", label: "Desk", transport: { kind: "mesh" } },
                state: this.other,
              },
            ]
          : []),
      ],
    });
  }

  /** The machine now answers as another server (reset or reinstalled). */
  changeServer(serverId: string): void {
    this.serverId = serverId;
    this.revision++;
    for (const waiter of this.machineWaiters.splice(0)) waiter(this.machinesJson());
  }

  /**
   * The machine reconnected to the same server under a new session grant,
   * published as one connected snapshot (no disconnected state between).
   */
  reconnectSession(sessionId: string): void {
    this.sessionId = sessionId;
    this.revision++;
    for (const waiter of this.machineWaiters.splice(0)) waiter(this.machinesJson());
  }

  /** The machine's connection becomes `state` (facade JSON); `null` is connected. */
  setConnection(state: Record<string, unknown> | null): void {
    this.connection = state;
    this.revision++;
    for (const waiter of this.machineWaiters.splice(0)) waiter(this.machinesJson());
  }

  /** The second machine (`pc`) is listed with `state` (facade JSON), or changes to it. */
  setOther(state: Record<string, unknown>): void {
    this.other = state;
    this.revision++;
    for (const waiter of this.machineWaiters.splice(0)) waiter(this.machinesJson());
  }

  /** Queues `items` on `streamId`, checkpointed at `after` when given. */
  send(
    streamId: string,
    stream: "thread" | "shell",
    items: readonly (ThreadItem | ShellItem)[],
    after?: number,
  ): void {
    this.enqueue({
      machine_id: this.machineId,
      stream_id: streamId,
      event: { kind: "items", items: items.map((item) => ({ stream, item })) },
      ...(after === undefined
        ? {}
        : { checkpoint: { server_id: this.serverId, after: String(after) } }),
    });
  }

  end(streamId: string, end: unknown): void {
    this.enqueue({
      machine_id: this.machineId,
      stream_id: streamId,
      event: { kind: "ended", end },
    });
  }

  /** The client's consumer goes away: every open stream stops (`nextBatch` answers null). */
  stopConsumer(): void {
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  /** The stream id of the latest open of `request`'s stream (and thread). */
  latest(stream: string, threadId?: string): string {
    const open = [...this.opens].reverse().find((entry) => {
      const request = entry.request as { stream: string; thread_id?: string };
      return (
        request.stream === stream && (threadId === undefined || request.thread_id === threadId)
      );
    });
    if (!open) throw new Error(`No ${stream} stream was opened.`);
    return open.streamId;
  }

  private enqueue(envelope: unknown): void {
    this.queue.push(envelope);
    if (this.waiters.length === 0) return;
    this.form();
    const json = this.json(this.batches[0]!);
    for (const waiter of this.waiters.splice(0)) waiter(json);
  }

  private form(): void {
    this.batches.push({ seq: ++this.seq, envelopes: this.queue });
    this.queue = [];
  }

  private json(batch: { seq: number; envelopes: unknown[] }): string {
    return JSON.stringify({ seq: String(batch.seq), envelopes: batch.envelopes });
  }

  readonly native: NoliRuntimeNativeModule = {
    start: async () => ({ abiVersion: 3, opens: 1, opened: true }),
    enable: async () => undefined,
    login: async () => undefined,
    disconnect: async () => undefined,
    nextStatus: () => new Promise(() => undefined),
    diagnostics: () => Promise.reject(new Error("unused")),
    addListener: () => ({ remove: () => undefined }),
    discover: async () => undefined,
    pairStart: () => Promise.reject(new Error("unused")),
    pairConfirm: async () => undefined,
    forget: async () => undefined,
    reset: async () => undefined,
    acknowledgeStateReset: async () => undefined,
    status: () => Promise.reject(new Error("unused")),
    discardProtectedState: async () => undefined,
    pairCancel: async () => undefined,
    machines: async () => this.machinesJson(),
    nextMachines: (after) => {
      if (Number(after) < this.revision) return Promise.resolve(this.machinesJson());
      const { promise, resolve } = Promise.withResolvers<string>();
      this.machineWaiters.push(resolve);
      return promise;
    },
    reconnect: async (machineId) => {
      this.reconnects.push(machineId);
    },
    wake: async (machineId) => {
      this.wakes.push(machineId);
    },
    call: async (_machine, call) => {
      this.calls.push({ kind: "call", payload: JSON.parse(call) });
      return JSON.stringify({ command: "threads.history", result: { items: [], before: null } });
    },
    admit: async (machineId, call) => {
      const parsed = JSON.parse(call) as { command: { command: string; thread_id?: string } };
      this.calls.push({ kind: "admit", payload: parsed });
      return JSON.stringify({
        command_id: `op-${++this.operations}`,
        machine_id: machineId,
        server_id: this.serverId,
        command: parsed.command.command,
        target: { kind: "thread", thread_id: parsed.command.thread_id ?? "" },
      });
    },
    dispatch: async (operation, call) => {
      this.calls.push({ kind: "dispatch", payload: [JSON.parse(operation), JSON.parse(call)] });
      return this.dispatchResult();
    },
    operationStatus: async (operation) => {
      this.calls.push({ kind: "status", payload: JSON.parse(operation) });
      return this.statusResult();
    },
    openStream: async (_machine, request, from) => {
      if (this.openError) {
        throw Object.assign(new Error(this.openError), { code: "client_error" });
      }
      const streamId = String(++this.nextStream);
      this.opens.push({ streamId, request: JSON.parse(request), from: from && JSON.parse(from) });
      return streamId;
    },
    closeStream: async (_machine, streamId) => {
      this.closes.push(streamId);
      this.events.push(`close:${streamId}`);
    },
    nextBatch: (applied) => {
      this.acks.push(applied);
      this.events.push(`ack:${applied}`);
      this.onAck(applied);
      this.batches = this.batches.filter((batch) => batch.seq > Number(applied));
      if (this.batches.length === 0 && this.queue.length > 0) this.form();
      if (this.batches.length > 0) return Promise.resolve(this.json(this.batches[0]!));
      const { promise, resolve } = Promise.withResolvers<string | null>();
      this.waiters.push(resolve);
      return promise;
    },
  };
}
