import type { UiCommand } from "@melonsmasher/noli-contracts";

import { createTerminalHost } from "../../../modules/noli-runtime/src/terminal";
import { TerminalController } from "./controller";
import { FakeTerminalServer, KERNEL, PASSWORD, RAW } from "./testing/fake-server";
import { XtermSurface } from "./testing/xterm-surface";

// The terminal end to end below the screen: the app's controller, Noli's
// shared TerminalSession, the runtime's host adapter and a scripted server,
// rendered by a real (headless) terminal behind the TerminalSurface
// interface. Covers the terminal's pipelining, interrupt, resize, resume,
// reset, uncertain input, lifetime and prediction acceptance in the terms
// a test can observe.

const { output, input } = FakeTerminalServer;

let clock = 0;

async function settle(ms = 0) {
  await jest.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function setup(options: { mode?: "always" | "adaptive" | "never" } = {}) {
  const server = new FakeTerminalServer();
  const surface = new XtermSurface(40, 6);
  const controller = new TerminalController({
    machineId: "machine-1",
    threadId: "thread-1",
    host: createTerminalHost(server),
    surface,
    cols: 40,
    rows: 6,
    mode: options.mode ?? "always",
    shellIntegration: true,
    now: () => clock,
  });
  void controller.start();
  await settle();
  return { server, surface, controller };
}

/** Opened, with the first input item (sequences continue from the server's). */
async function attached(discipline = KERNEL) {
  const parts = await setup();
  parts.server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    input(0, 0, discipline),
  ]);
  await settle();
  return parts;
}

const commands = (server: FakeTerminalServer, name: UiCommand["command"]) =>
  server.commands.filter((command) => command.command === name);

const text = (surface: XtermSurface, line = 0) =>
  surface.term.buffer.active.getLine(line)?.translateToString(true) ?? "";

beforeEach(() => {
  jest.useFakeTimers();
  clock = 0;
});

afterEach(() => {
  jest.useRealTimers();
});

test("opens a login shell for the thread and streams it without polling", async () => {
  const { server, surface, controller } = await setup();
  expect(commands(server, "terminal.open")).toEqual([
    { command: "terminal.open", thread_id: "thread-1", cols: 40, rows: 6, shell_integration: true },
  ]);
  expect(server.streamsOpened).toHaveLength(1);
  expect(server.streamsOpened[0]!.request).toEqual({
    stream: "terminal",
    terminal_id: "term-1",
    after: null,
  });
  expect(server.streamsOpened[0]!.from).toBeNull();
  server.emit([{ type: "reset", reason: "initial", offset: 7, data: "$ hello" }, input(0)]);
  await settle();
  expect(text(surface)).toBe("$ hello");
  expect(controller.state.status).toBe("live");
  expect(controller.state.gap).toBe(false);
  await settle(5000);
  expect(commands(server, "terminal.read")).toEqual([]);
});

test("a 200 KiB paste keeps at most 8 frames and 64 KiB in flight and arrives whole", async () => {
  const { server, controller } = await attached();
  server.holdWrites = true;
  const paste = "x".repeat(200 * 1024);
  expect(controller.paste(paste).kind).toBe("send");
  await settle();
  expect(server.pending.length).toBeLessThanOrEqual(8);
  while (server.pending.length > 0) {
    server.releaseWrites();
    await settle();
  }
  expect(server.maxInFlight).toBe(8);
  expect(server.maxInFlightBytes).toBeLessThanOrEqual(64 * 1024);
  expect(server.received("term-1")).toBe(paste);
});

test("backpressure retries the refused frame with the same sequence and bytes", async () => {
  const { server, controller } = await attached();
  server.refuse.set(1, { class: "conflict", code: "terminal.backpressure", message: "full" });
  controller.type("ls");
  await settle();
  expect(commands(server, "terminal.write")).toHaveLength(1);
  await settle(50);
  const writes = commands(server, "terminal.write");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(server.received("term-1")).toBe("ls");
});

test("Ctrl+C during a paste interrupts at once and discards what was still queued", async () => {
  const { server, controller } = await attached();
  server.holdWrites = true;
  controller.paste("y".repeat(200 * 1024));
  await settle();
  const before = commands(server, "terminal.write").length;
  controller.type("\x03");
  await settle();
  const interrupts = commands(server, "terminal.interrupt");
  expect(interrupts).toEqual([
    { command: "terminal.interrupt", terminal_id: "term-1", sequence: before + 1 },
  ]);
  server.releaseWrites();
  await settle(1000);
  // Nothing after the interrupt, and Ctrl+C itself is never written as a byte.
  expect(commands(server, "terminal.write").length).toBe(before);
  expect(
    commands(server, "terminal.write").some(
      (write) => write.command === "terminal.write" && write.data.includes(3),
    ),
  ).toBe(false);
  expect(server.received("term-1").length).toBeLessThan(200 * 1024);
});

test("a resize during a paste is sent at once, not queued behind it", async () => {
  const { server, controller } = await attached();
  server.holdWrites = true;
  controller.paste("z".repeat(200 * 1024));
  await settle();
  controller.resize(50, 12);
  await settle(40);
  expect(commands(server, "terminal.resize")).toEqual([
    { command: "terminal.resize", terminal_id: "term-1", cols: 50, rows: 12 },
  ]);
  expect(server.pending.length).toBeGreaterThan(0);
});

test("a dropped stream resumes after the last rendered byte, with nothing lost or repeated", async () => {
  const { server, surface } = await attached();
  server.emit([output("abc", 5)]);
  await settle();
  server.end({
    kind: "ended",
    end: {
      reason: "failed",
      error: {
        class: "transport",
        code: "connection.lost",
        message: "lost",
        correlation_id: "c1",
        retry: { kind: "now" },
      },
    },
  });
  await settle();
  expect(server.streamsOpened.filter((stream) => !stream.closed)).toHaveLength(0);
  await settle(1000);
  const reopened = server.live;
  expect(reopened.request).toEqual({ stream: "terminal", terminal_id: "term-1", after: null });
  expect(reopened.from).toEqual({ server_id: server.serverId, after: "5" });
  // A repeat of rendered output is dropped; what follows is rendered once.
  server.emit([output("abc", 5), output("def", 8)], reopened);
  await settle();
  expect(text(surface)).toBe("$ abcdef");
});

test("a reset after output replaces the screen and shows the gap notice", async () => {
  const { server, surface, controller } = await attached();
  server.emit([output("old", 5)]);
  await settle();
  server.emit([{ type: "reset", reason: "pruned", offset: 2_000_000, data: "newest" }]);
  await settle();
  expect(text(surface)).toBe("newest");
  expect(controller.state.gap).toBe(true);
});

test("uncertain input is reconciled on the same PTY and never replayed into a new one", async () => {
  const { server, controller } = await attached();
  server.refuse.set(1, {
    class: "transport",
    code: "terminal.input_uncertain",
    message: "lost reply",
  });
  controller.type("q");
  await settle();
  expect(controller.state.status).toBe("reconnecting");
  // The stream reports the PTY accepted nothing: the same frame is resent there.
  server.emit([input(0)]);
  await settle();
  const writes = commands(server, "terminal.write");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(server.received("term-1")).toBe("q");
  // A new shell starts with no input of the old one.
  await controller.restart();
  await settle();
  expect(commands(server, "terminal.open")).toHaveLength(2);
  expect(
    commands(server, "terminal.write").filter(
      (write) => write.command === "terminal.write" && write.terminal_id === "term-2",
    ),
  ).toEqual([]);
});

test("a reclaimed terminal shows as missing, and Restart opens a new shell", async () => {
  const { server, controller } = await attached();
  server.end({
    kind: "ended",
    end: {
      reason: "failed",
      error: {
        class: "input",
        code: "terminal.missing",
        message: "This terminal is closed or does not exist.",
        correlation_id: "c2",
        retry: { kind: "never" },
      },
    },
  });
  await settle(2000);
  expect(controller.state.status).toBe("missing");
  // Final: no reopen loop.
  expect(server.streamsOpened).toHaveLength(1);
  await controller.restart();
  await settle();
  expect(controller.state.status).toBe("live");
  expect(server.live.request).toEqual({ stream: "terminal", terminal_id: "term-2", after: null });
});

test("the 16-terminal cap is reported as such", async () => {
  const server = new FakeTerminalServer();
  server.terminalOpenFailure = {
    class: "conflict",
    code: "terminal.limit",
    message: "Close a terminal before opening another (limit 16).",
  };
  const controller = new TerminalController({
    machineId: "machine-1",
    threadId: "thread-1",
    host: createTerminalHost(server),
    surface: new XtermSurface(40, 6),
    cols: 40,
    rows: 6,
    mode: "always",
    shellIntegration: true,
  });
  await controller.start();
  expect(controller.state.status).toBe("limit");
});

test("a server without the terminal stream falls back to polling, with prediction off", async () => {
  const server = new FakeTerminalServer();
  server.openFailure = {
    class: "capability",
    code: "feature.unsupported",
    message: "terminal.stream",
  };
  const surface = new XtermSurface(40, 6);
  const controller = new TerminalController({
    machineId: "machine-1",
    threadId: "thread-1",
    host: createTerminalHost(server),
    surface,
    cols: 40,
    rows: 6,
    mode: "always",
    shellIntegration: true,
  });
  void controller.start();
  await settle(200);
  expect(controller.state.legacy).toBe(true);
  expect(commands(server, "terminal.read").length).toBeGreaterThan(1);
  controller.type("abc");
  await settle(200);
  expect(surface.overlay?.cells ?? []).toEqual([]);
});

test("typed characters show before their echo and give way to it without stray glyphs", async () => {
  const { server, surface, controller } = await attached(KERNEL);
  controller.type("a");
  server.emit([output("a", 3, 1), input(1, 1)]);
  await settle();
  controller.type("b");
  await settle();
  expect(surface.overlay!.cells.map((cell) => [cell.col, cell.chars])).toEqual([[3, "b"]]);
  expect(surface.overlay!.caret).toEqual({ line: 0, col: 4 });
  server.emit([output("b", 4, 2), input(2, 2)]);
  await settle();
  expect(surface.overlay).toEqual({ cells: [], caret: null });
  expect(text(surface)).toBe("$ ab");
});

test("nothing typed at a password prompt is predicted", async () => {
  const { server, surface, controller } = await attached(KERNEL);
  // Trust earned on the prompt row, then the program turns echo off.
  controller.type("a");
  server.emit([output("a", 3, 1), input(1, 1)]);
  await settle();
  server.emit([output("\r\nPassword: ", 16, 1, PASSWORD), input(1, 1, PASSWORD)]);
  await settle();
  for (const ch of "hunter2") controller.type(ch);
  await settle();
  expect(surface.overlay).toEqual({ cells: [], caret: null });
  // Concealed (SGR 8) output withdraws predictions in raw mode too.
  const raw = await attached(RAW);
  raw.server.emit([output("\x1b]133;B;noli=secret\x07", 30, 0, RAW)]);
  await settle();
  raw.controller.type("a");
  raw.server.emit([output("a", 31, 1, RAW), input(1, 1, RAW)]);
  await settle();
  raw.controller.type("bc");
  await settle();
  expect(raw.surface.overlay!.cells.length).toBeGreaterThan(0);
  raw.server.emit([output("\x1b[8mb", 36, 2, RAW)]);
  await settle();
  expect(raw.surface.overlay).toEqual({ cells: [], caret: null });
});

test("Ctrl and Alt are one-shot, and Ctrl+C from the bar interrupts", async () => {
  const { server, controller } = await attached();
  controller.toggleModifier("ctrl");
  expect(controller.state.modifier).toBe("ctrl");
  controller.type("a");
  controller.toggleModifier("alt");
  controller.type("f");
  controller.type("z");
  await settle();
  expect(server.received("term-1")).toBe("\x01\x1bfz");
  expect(controller.state.modifier).toBeNull();
  controller.toggleModifier("ctrl");
  controller.type("c");
  await settle();
  expect(commands(server, "terminal.interrupt")).toHaveLength(1);
});

test("arrows follow the terminal's cursor-key mode", async () => {
  const { server, controller } = await attached();
  controller.key("up");
  server.emit([output("\x1b[?1h", 7)]);
  await settle();
  controller.key("up");
  controller.key("home");
  controller.toggleModifier("ctrl");
  controller.key("left");
  await settle();
  expect(server.received("term-1")).toBe("\x1b[A\x1bOA\x1bOH\x1b[1;5D");
});

test("a paste is cleaned, bracketed when the program asks, and refused whole above 256 KiB", async () => {
  const { server, controller } = await attached();
  controller.paste("one\ntwo\x1b[201~\x03");
  server.emit([output("\x1b[?2004h", 10)]);
  await settle();
  controller.paste("three\r\nfour");
  await settle();
  expect(server.received("term-1")).toBe("one\rtwo [201~ \x1b[200~three\rfour\x1b[201~");
  const before = commands(server, "terminal.write").length;
  expect(controller.paste("w".repeat(300 * 1024)).kind).toBe("too_large");
  expect(controller.state.warning).toContain("256 KiB");
  await settle();
  expect(commands(server, "terminal.write").length).toBe(before);
});

test("terminal answers to queries go back to the PTY", async () => {
  const { server } = await attached();
  server.emit([output("\x1b[6n", 6)]);
  await settle();
  expect(server.received("term-1")).toBe("\x1b[1;3R");
});

test("closing releases the PTY and the renderer; input is never logged", async () => {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
    jest.spyOn(console, name).mockImplementation(() => undefined),
  );
  const { server, surface, controller } = await attached();
  controller.type("s3cr3t-token");
  await settle();
  controller.dispose();
  await settle();
  expect(commands(server, "terminal.close")).toEqual([
    { command: "terminal.close", terminal_id: "term-1" },
  ]);
  expect(surface.disposed).toBe(true);
  for (const spy of spies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain("s3cr3t");
    spy.mockRestore();
  }
});
