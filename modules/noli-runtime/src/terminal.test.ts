import { ClientError } from "./client";
import { MeshError } from "./errors";
import { createTerminalHost, toTerminalFailure, type TerminalTransport } from "./terminal";

test("failures carry the contract class and code the session decides on", () => {
  const client = new ClientError(
    { class: "conflict", code: "terminal.backpressure", message: "full" },
    "{}",
  );
  expect(toTerminalFailure(client)).toMatchObject({
    class: "conflict",
    code: "terminal.backpressure",
  });
  // Connection-level runtime failures are waited out; the rest are final.
  expect(toTerminalFailure(new MeshError("unavailable", "down"))).toMatchObject({
    class: "transport",
  });
  expect(toTerminalFailure(new MeshError("cancelled", "reload"))).toMatchObject({
    class: "internal",
  });
  expect(toTerminalFailure(new Error("boom"))).toMatchObject({
    class: "internal",
    code: "terminal.client",
  });
});

function transport(overrides: Partial<TerminalTransport["streams"]> = {}) {
  const opened: { request: unknown; from: unknown; stopped?: (error: MeshError) => void }[] = [];
  const value: TerminalTransport = {
    call: () => Promise.reject(new Error("unused")),
    streams: {
      open: async (_machine, request, options) => {
        opened.push({ request, from: options.from ?? null, stopped: options.onStopped });
        return { close: () => undefined };
      },
      ...overrides,
    },
  };
  return { value, opened };
}

test("a stopped consumer ends the stream as a lost connection, so the session reopens it", async () => {
  const { value, opened } = transport();
  const host = createTerminalHost(value);
  const events: unknown[] = [];
  await host.open("m", { stream: "terminal", terminal_id: "t", after: null }, (event) =>
    events.push(event),
  );
  opened[0]!.stopped!(new MeshError("cancelled", "the consumer went away"));
  expect(events).toEqual([
    {
      kind: "ended",
      end: {
        reason: "failed",
        error: expect.objectContaining({ class: "transport", code: "mesh.cancelled" }),
      },
    },
  ]);
});

test("a resume without a checkpoint from this terminal's server starts over", async () => {
  const { value, opened } = transport();
  const host = createTerminalHost(value);
  await host.open("m", { stream: "terminal", terminal_id: "t", after: 42 }, () => undefined);
  expect(opened[0]).toMatchObject({
    request: { stream: "terminal", terminal_id: "t", after: null },
    from: null,
  });
});
