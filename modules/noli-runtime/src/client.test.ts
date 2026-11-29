import { ClientError, createFacadeClient, parseMachines, toClientError } from "./client";
import { MeshError } from "./errors";
import type { NoliRuntimeNativeModule } from "./native";

const BIG = "18446744073709551615"; // u64 max: not representable as a double

const machinesJson = (revision: string, state: unknown) =>
  JSON.stringify({
    revision,
    machines: [
      {
        machine: {
          id: "a".repeat(64),
          label: "studio",
          transport: { kind: "mesh", instance_id: "a".repeat(64) },
        },
        state,
      },
    ],
  });

const shellBatch = (seq: string, streamId: string, event: unknown) =>
  JSON.stringify({ seq, envelopes: [{ machine_id: "m", stream_id: streamId, event }] });

const SNAPSHOT = {
  kind: "items",
  items: [
    {
      stream: "shell",
      item: {
        type: "snapshot",
        position: "9007199254740993",
        reason: "initial",
        projects: [],
        threads: [{ id: "t1", title: "Fix the build", needs_attention: true, unread: false }],
      },
    },
  ],
};

function fakeNative(overrides: Partial<NoliRuntimeNativeModule>): NoliRuntimeNativeModule {
  const refuse = async () => {
    throw new Error("unexpected call");
  };
  return {
    start: refuse,
    enable: refuse,
    login: refuse,
    disconnect: refuse,
    nextStatus: refuse,
    diagnostics: refuse,
    addListener: () => ({ remove: () => undefined }),
    discover: refuse,
    pairStart: refuse,
    pairConfirm: refuse,
    forget: refuse,
    reset: refuse,
    acknowledgeStateReset: refuse,
    status: refuse,
    discardProtectedState: refuse,
    pairCancel: refuse,
    machines: refuse,
    nextMachines: refuse,
    reconnect: refuse,
    wake: refuse,
    call: refuse,
    admit: refuse,
    dispatch: refuse,
    operationStatus: refuse,
    openStream: refuse,
    closeStream: refuse,
    nextBatch: refuse,
    ...overrides,
  };
}

describe("parseMachines", () => {
  it("keeps revisions as exact u64 strings and reads each connection state", () => {
    const connected = parseMachines(
      machinesJson(BIG, {
        state: "connected",
        server: { server_id: "srv-1" },
        session: { method: "paired_key", session_id: "session-1" },
        features: ["terminal.stream"],
      }),
    );
    expect(connected.revision).toBe(BIG);
    expect(connected.machines[0]).toMatchObject({
      label: "studio",
      connection: {
        state: "connected",
        method: "paired_key",
        serverId: "srv-1",
        sessionId: "session-1",
        features: ["terminal.stream"],
      },
    });
    expect(
      parseMachines(
        machinesJson("2", { state: "failed", code: "mesh.not_paired", reason: "Not paired." }),
      ).machines[0]?.connection,
    ).toEqual({ state: "failed", code: "mesh.not_paired", reason: "Not paired." });
    expect(
      parseMachines(machinesJson("3", { state: "connecting", attempt: 2, stage: "handshake" }))
        .machines[0]?.connection,
    ).toEqual({ state: "connecting", attempt: 2, stage: "handshake" });
    expect(
      parseMachines(
        machinesJson("4", {
          state: "reconnecting",
          attempt: 3,
          code: "mesh.unreachable",
          reason: "Unreachable.",
          retry_in_ms: 4000,
        }),
      ).machines[0]?.connection,
    ).toEqual({
      state: "reconnecting",
      attempt: 3,
      code: "mesh.unreachable",
      reason: "Unreachable.",
      retryInMs: 4000,
    });
  });

  it("refuses a connect stage this build doesn't know", () => {
    expect(() =>
      parseMachines(machinesJson("5", { state: "connecting", attempt: 1, stage: "teleporting" })),
    ).toThrow(/stage/);
  });

  it("refuses a numeric revision (a lossy IEEE-754 value) and unknown states", () => {
    expect(() => parseMachines(JSON.stringify({ revision: 3, machines: [] }))).toThrow(/revision/);
    expect(() => parseMachines(machinesJson("1", { state: "sleeping" }))).toThrow(/machine state/);
  });
});

describe("stream router", () => {
  const items = (...entries: unknown[]) => ({ kind: "items", items: entries });
  const summary = (position: string, revision: string) => ({
    stream: "thread",
    item: {
      type: "summary",
      position,
      thread: { id: "t1", title: "x", revision, created_ms: "1700000000000", state: "active" },
    },
  });

  it("routes decoded envelopes in order and acknowledges a batch only after its handlers settle", async () => {
    const asked: string[] = [];
    const { promise: committed, resolve: commit } = Promise.withResolvers<void>();
    const batches = [
      JSON.stringify({
        seq: "7",
        envelopes: [
          {
            machine_id: "m",
            stream_id: "3",
            event: items(summary("9007199254740993", "12")),
            checkpoint: { server_id: "srv", after: "9007199254740993" },
          },
          { machine_id: "m", stream_id: "3", event: { kind: "interrupted", reason: "net" } },
        ],
      }),
    ];
    const ended = Promise.withResolvers<void>();
    const client = createFacadeClient(
      fakeNative({
        openStream: async (_machine, request, from) => {
          expect(JSON.parse(request)).toEqual({ stream: "thread", thread_id: "t1", after: null });
          expect(JSON.parse(from!)).toEqual({ server_id: "srv", after: "5" });
          return "3";
        },
        nextBatch: async (applied) => {
          asked.push(applied);
          const next = batches.shift();
          if (next) return next;
          ended.resolve();
          return new Promise(() => undefined);
        },
      }),
    );
    const seen: unknown[] = [];
    const delivered = Promise.withResolvers<void>();
    await client.streams.open(
      "m",
      { stream: "thread", thread_id: "t1", after: null },
      {
        from: { server_id: "srv", after: "5" },
        onEnvelope: (envelope) => {
          seen.push(envelope);
          if (seen.length === 2) delivered.resolve();
          return envelope.event.kind === "items" ? committed : undefined;
        },
      },
    );
    await delivered.promise;
    // Delivered, decoded (safe u64 values become numbers, the cursor stays exact),
    // but not acknowledged: the commit is still open.
    expect(seen).toEqual([
      {
        machineId: "m",
        streamId: "3",
        event: items({
          stream: "thread",
          item: {
            type: "summary",
            position: "9007199254740993",
            thread: {
              id: "t1",
              title: "x",
              revision: 12,
              created_ms: 1700000000000,
              state: "active",
            },
          },
        }),
        checkpoint: { server_id: "srv", after: "9007199254740993" },
      },
      {
        machineId: "m",
        streamId: "3",
        event: { kind: "interrupted", reason: "net" },
        checkpoint: null,
      },
    ]);
    expect(asked).toEqual(["0"]);
    commit();
    await ended.promise;
    expect(asked).toEqual(["0", "7"]);
  });

  it("holds a batch for a stream whose open hasn't answered yet, and drops a closed stream's envelopes", async () => {
    const opened = Promise.withResolvers<string>();
    const gate = Promise.withResolvers<void>();
    let served = false;
    const client = createFacadeClient(
      fakeNative({
        openStream: (_machine, request) =>
          JSON.parse(request).stream === "shell" ? opened.promise : Promise.resolve("9"),
        closeStream: async () => undefined,
        nextBatch: async () => {
          if (served) return new Promise<string>(() => undefined);
          served = true;
          await gate.promise;
          return JSON.stringify({
            seq: "1",
            envelopes: [
              { machine_id: "m", stream_id: "9", event: items() },
              { machine_id: "m", stream_id: "4", event: items() },
            ],
          });
        },
      }),
    );
    const closed: unknown[] = [];
    const other = await client.streams.open(
      "m",
      { stream: "server" },
      { onEnvelope: (envelope) => void closed.push(envelope) },
    );
    await other.close();
    const late = Promise.withResolvers<string>();
    const shell = client.streams.open(
      "m",
      { stream: "shell", after: null },
      { onEnvelope: (envelope) => late.resolve(envelope.streamId) },
    );
    // The batch carrying the shell's first envelope arrives before its open answers.
    gate.resolve();
    opened.resolve("4");
    await shell;
    await expect(late.promise).resolves.toBe("4");
    expect(closed).toEqual([]);
  });

  it("closes a stream whose work failed before acknowledging its batch", async () => {
    const order: string[] = [];
    let served = false;
    const client = createFacadeClient(
      fakeNative({
        openStream: async () => "6",
        closeStream: async (_machine, stream) => void order.push(`close:${stream}`),
        nextBatch: async (applied) => {
          order.push(`ack:${applied}`);
          if (served) return new Promise<string>(() => undefined);
          served = true;
          return JSON.stringify({
            seq: "1",
            envelopes: [{ machine_id: "m", stream_id: "6", event: items() }],
          });
        },
      }),
    );
    const stopped = Promise.withResolvers<MeshError>();
    await client.streams.open(
      "m",
      { stream: "shell", after: null },
      {
        onEnvelope: () => Promise.reject(new Error("disk full")),
        onStopped: stopped.resolve,
      },
    );
    await expect(stopped.promise).resolves.toMatchObject({ code: "storage" });
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    // Batch 1 was acknowledged only after its failed stream was closed.
    expect(order.slice(0, 2)).toEqual(["ack:0", "close:6"]);
    expect(client.streams.size).toBe(0);
  });

  it("tells every open stream when the client stops", async () => {
    const client = createFacadeClient(
      fakeNative({ openStream: async () => "1", nextBatch: async () => null }),
    );
    const stopped = Promise.withResolvers<MeshError>();
    await client.streams.open(
      "m",
      { stream: "gateway" },
      { onEnvelope: () => undefined, onStopped: stopped.resolve },
    );
    await expect(stopped.promise).resolves.toMatchObject({ code: "cancelled" });
    expect(client.streams.size).toBe(0);
  });
});

describe("journaled mutations", () => {
  it("admits, dispatches with the same operation and decodes results and receipts", async () => {
    const operation = JSON.stringify({
      command_id: "c1",
      machine_id: "m",
      server_id: "srv",
      command: "queued.remove",
      target: { kind: "thread", thread_id: "t1" },
    });
    const sent: unknown[] = [];
    const client = createFacadeClient(
      fakeNative({
        admit: async (_machine, call) => {
          sent.push(["admit", JSON.parse(call)]);
          return operation;
        },
        dispatch: async (op, call) => {
          sent.push(["dispatch", op, JSON.parse(call)]);
          // A result with 64-bit fields: AttachmentChunk's offset and total.
          return JSON.stringify({
            command: "attachments.read",
            result: { data: "", offset: "0", total: "41" },
          });
        },
        operationStatus: async (op) => {
          sent.push(["status", op]);
          return JSON.stringify({
            state: "uncertain",
            reason: { kind: "result_expired", succeeded: true },
          });
        },
      }),
    );
    const call = {
      command: { command: "queued.remove", thread_id: "t1", id: "q", expected_revision: 40 },
      expected: "40",
    } as const;
    const admitted = await client.admit("m", call);
    expect(admitted).toMatchObject({
      commandId: "c1",
      serverId: "srv",
      command: "queued.remove",
      target: { kind: "thread", thread_id: "t1" },
    });
    await expect(client.dispatch(admitted, call)).resolves.toEqual({
      command: "attachments.read",
      result: { data: "", offset: 0, total: 41 },
    });
    await expect(client.operationStatus(admitted)).resolves.toEqual({
      state: "uncertain",
      reason: { kind: "result_expired", succeeded: true },
    });
    expect(sent).toEqual([
      ["admit", { command: call.command, expected: "40" }],
      ["dispatch", operation, { command: call.command, expected: "40" }],
      ["status", operation],
    ]);
  });
});

describe("toClientError", () => {
  it("keeps the facade's UiError and its code", () => {
    const json =
      '{"class":"input","code":"machine.unknown","message":"Unknown machine.","correlation_id":"c","retry":{"kind":"never"}}';
    const error = toClientError(Object.assign(new Error(json), { code: "client_error" }));
    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).error.code).toBe("machine.unknown");
    expect((error as ClientError).json).toBe(json);
  });

  it("leaves Mesh Core errors as MeshErrors", () => {
    const error = toClientError(Object.assign(new Error("Not paired."), { code: "not_paired" }));
    expect(error).toBeInstanceOf(MeshError);
    expect(error).not.toBeInstanceOf(ClientError);
    expect(error.code).toBe("not_paired");
  });
});

describe("readInbox", () => {
  it("opens the shell stream, acknowledges batches by their exact seq and closes the stream", async () => {
    const asked: string[] = [];
    const closed: string[] = [];
    const batches = [
      shellBatch("9007199254740993", "5", { kind: "items", items: [] }),
      shellBatch("9007199254740994", "5", SNAPSHOT),
    ];
    const client = createFacadeClient(
      fakeNative({
        openStream: async (_machine, request) => {
          expect(JSON.parse(request)).toEqual({ stream: "shell", after: null });
          return "5";
        },
        nextBatch: async (applied) => {
          asked.push(applied);
          return batches.shift() ?? null;
        },
        closeStream: async (_machine, stream) => {
          closed.push(stream);
        },
      }),
    );
    expect(await client.readInbox("m")).toEqual([
      { id: "t1", title: "Fix the build", needs_attention: true, unread: false },
    ]);
    // Each batch is acknowledged by asking for the next with its exact seq.
    expect(asked.slice(0, 2)).toEqual(["0", "9007199254740993"]);
    expect(closed).toEqual(["5"]);
  });

  it("closes the stream and fails typed when it is interrupted before the snapshot", async () => {
    const closed: string[] = [];
    const client = createFacadeClient(
      fakeNative({
        openStream: async () => "5",
        nextBatch: async () =>
          shellBatch("1", "5", { kind: "interrupted", reason: "mesh.unavailable" }),
        closeStream: async (_machine, stream) => {
          closed.push(stream);
        },
      }),
    );
    await expect(client.readInbox("m")).rejects.toMatchObject({ code: "unavailable" });
    expect(closed).toEqual(["5"]);
  });
});

describe("serverInfo", () => {
  it("sends server.info and surfaces a facade refusal as a ClientError", async () => {
    const sent: unknown[] = [];
    const client = createFacadeClient(
      fakeNative({
        call: async (_machine, call) => {
          sent.push(JSON.parse(call));
          throw Object.assign(
            new Error('{"class":"input","code":"machine.unknown","message":"Unknown machine."}'),
            { code: "client_error" },
          );
        },
      }),
    );
    await expect(client.serverInfo("nope")).rejects.toMatchObject({
      code: "client_error",
      error: { code: "machine.unknown" },
    });
    expect(sent).toEqual([{ command: { command: "server.info" }, expected: null }]);
  });
});

/**
 * The facade's per-consumer outbox (noli-client-mobile hub): envelopes queue,
 * `nextBatch(applied)` drops every batch up to `applied` and returns the
 * oldest unacknowledged batch, or waits for envelopes to form one. Every
 * waiter gets the same batch.
 */
function outbox() {
  let seq = 0;
  let batches: { seq: number; envelopes: unknown[] }[] = [];
  let queue: unknown[] = [];
  let waiters: ((json: string) => void)[] = [];
  const form = () => {
    seq += 1;
    batches.push({ seq, envelopes: queue });
    queue = [];
  };
  const json = (batch: { seq: number; envelopes: unknown[] }) =>
    JSON.stringify({ seq: String(batch.seq), envelopes: batch.envelopes });
  const enqueue = (machineId: string, streamId: string, event: unknown) => {
    queue.push({ machine_id: machineId, stream_id: streamId, event });
    if (waiters.length > 0) {
      form();
      const batch = batches[0]!;
      for (const waiter of waiters) waiter(json(batch));
      waiters = [];
    }
  };
  const nextBatch = (applied: string) => {
    batches = batches.filter((batch) => batch.seq > Number(applied));
    if (batches.length === 0 && queue.length > 0) form();
    if (batches.length > 0) return Promise.resolve(json(batches[0]!));
    const { promise, resolve } = Promise.withResolvers<string>();
    waiters.push(resolve);
    return promise;
  };
  return { enqueue, nextBatch };
}

const settles = <T>(promise: Promise<T>, ms = 500) =>
  Promise.race([
    promise.then(() => "settled"),
    new Promise<string>((resolve) => setTimeout(() => resolve("hung"), ms)),
  ]);

describe("concurrent inbox reads", () => {
  it("never lose a read's snapshot to another read's acknowledgement", async () => {
    const box = outbox();
    let streams = 0;
    const client = createFacadeClient(
      fakeNative({
        openStream: async (machineId) => {
          streams += 1;
          const id = String(streams);
          // The second machine answers at once; its open returns a moment later.
          if (machineId === "fast") {
            box.enqueue("fast", id, SNAPSHOT);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          return id;
        },
        nextBatch: box.nextBatch,
        closeStream: async () => undefined,
      }),
    );
    const slow = client.readInbox("slow");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const fast = client.readInbox("fast");
    await new Promise((resolve) => setTimeout(resolve, 30));
    box.enqueue("slow", "1", SNAPSHOT); // the slow machine's snapshot
    expect(await settles(slow)).toBe("settled");
    expect(await settles(fast)).toBe("settled");
    await expect(fast).resolves.toHaveLength(1);
  });
});
